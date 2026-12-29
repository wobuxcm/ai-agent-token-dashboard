import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectAndBuildSnapshot } from '../core/collector.mjs';
import { ensureDir } from '../core/utils.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WEB_DIR = path.resolve(__dirname, '..', 'web');

const DEFAULT_PORT = 17865;
const HOST = '127.0.0.1';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

const CSP_HEADER = [
  "default-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function csvEscape(v) {
  const str = String(v ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildSessionsCsv(snapshot, agentFilter) {
  const headers = [
    'Agent',
    '会话ID',
    '会话标题',
    '主模型',
    '子Agent',
    '状态',
    '首次活跃',
    '最近活跃',
    '含缓存总Token',
    '剔除缓存净增',
    '新增输入',
    '缓存命中',
    '模型输出',
    '思考Token',
    '缓存命中率(%)',
    '调用次数',
    '实扣积分',
  ];

  const rows = (snapshot.sessions || [])
    .filter((s) => !agentFilter || agentFilter === 'all' || s.agent === agentFilter)
    .map((s) => [
      s.agentName,
      s.id,
      s.title,
      s.primaryModel,
      s.isSubagent ? '是' : '否',
      s.isArchived ? '已归档(宿主已删)' : '现存',
      s.firstDate,
      s.lastDate,
      s.all,
      s.uncached,
      s.input,
      s.cacheRead,
      s.output,
      s.thinking,
      (s.cacheHitRate * 100).toFixed(1),
      s.requests,
      s.credit || 0,
    ]);

  // UTF-8 BOM so Microsoft Excel displays Chinese headers properly
  return '\uFEFF' + [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\r\n');
}

function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function startDashboardServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? DEFAULT_PORT);
  const autoExit = Boolean(options.autoExit ?? process.argv.includes('--auto-exit'));
  const graceMs = Number(options.graceMs ?? 3500);
  const startedAt = Date.now();

  let cachedSnapshot = null;
  let lastTz = '';
  const sseClients = new Set();
  let hadClient = false;
  let shutdownTimer = null;

  function getSnapshot(forceRefresh, tz) {
    const targetTz = tz || '';
    if (!cachedSnapshot || forceRefresh || targetTz !== lastTz) {
      cachedSnapshot = collectAndBuildSnapshot({
        sync: forceRefresh || !cachedSnapshot,
        timeZone: targetTz || undefined,
      });
      lastTz = targetTz;
    }
    return cachedSnapshot;
  }

  // Warm cache on boot
  getSnapshot(true, '');

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${HOST}:${port}`);
      const pathname = url.pathname;

      if (pathname === '/api/health') {
        sendJson(res, 200, {
          app: 'agent-token-dashboard',
          pid: process.pid,
          uptimeMs: Date.now() - startedAt,
          autoExit,
          clients: sseClients.size,
        });
        return;
      }

      if (pathname === '/api/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');

        hadClient = true;
        if (shutdownTimer) {
          clearTimeout(shutdownTimer);
          shutdownTimer = null;
        }
        sseClients.add(res);

        const ping = setInterval(() => {
          try {
            res.write(': ping\n\n');
          } catch {
            // handled on close
          }
        }, 15_000);

        req.on('close', () => {
          clearInterval(ping);
          sseClients.delete(res);
          if (autoExit && hadClient && sseClients.size === 0) {
            if (shutdownTimer) clearTimeout(shutdownTimer);
            shutdownTimer = setTimeout(() => {
              if (sseClients.size === 0) {
                server.close(() => process.exit(0));
                setTimeout(() => process.exit(0), 1000).unref();
              }
            }, graceMs);
          }
        });
        return;
      }

      if (pathname === '/api/snapshot') {
        const refresh = url.searchParams.get('refresh') === '1';
        const tz = url.searchParams.get('tz') || '';
        const snap = getSnapshot(refresh, tz);
        sendJson(res, 200, snap);
        return;
      }

      if (pathname === '/api/export') {
        const format = (url.searchParams.get('format') || 'json').toLowerCase();
        const agentFilter = url.searchParams.get('agent') || 'all';
        const tz = url.searchParams.get('tz') || '';
        const snap = getSnapshot(false, tz);
        const stamp = snap.today || new Date().toISOString().slice(0, 10);
        const suffix = agentFilter && agentFilter !== 'all' ? `-${agentFilter}` : '-all';

        if (format === 'csv') {
          const csv = buildSessionsCsv(snap, agentFilter);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="agent-token-usage${suffix}-${stamp}.csv"`,
            'Cache-Control': 'no-store',
          });
          res.end(csv);
          return;
        }

        const payload =
          agentFilter && agentFilter !== 'all'
            ? {
                exportedAt: new Date().toISOString(),
                scope: agentFilter,
                timeZone: snap.timeZone,
                today: snap.today,
                agent: snap.agents.find((a) => a.id === agentFilter) || null,
                sessions: snap.sessions.filter((s) => s.agent === agentFilter),
              }
            : {
                exportedAt: new Date().toISOString(),
                scope: 'all',
                ...snap,
              };

        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="agent-token-usage${suffix}-${stamp}.json"`,
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(payload, null, 2));
        return;
      }

      if (pathname === '/api/save-share-card' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const dataUrl = typeof body?.dataUrl === 'string' ? body.dataUrl : '';
        const match = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
        if (!match) {
          sendJson(res, 400, { ok: false, error: '无效的 PNG 图片数据' });
          return;
        }
        const rawScope = String(body?.scope || 'all').replace(/[^a-z0-9_-]/gi, '');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const outDir = path.join(os.homedir(), 'Pictures', 'AI-Token-Usage');
        ensureDir(outDir);
        const filename = `token-usage-${rawScope}-${stamp}.png`;
        const fullPath = path.join(outDir, filename);
        fs.writeFileSync(fullPath, Buffer.from(match[1], 'base64'));
        sendJson(res, 200, { ok: true, path: fullPath, filename });
        return;
      }

      // Static files under src/web
      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const normalized = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
      const filePath = path.join(WEB_DIR, normalized);

      if (!filePath.startsWith(WEB_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
      }

      const ext = path.extname(filePath).toLowerCase();
      const headers = {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = CSP_HEADER;
      }

      res.writeHead(200, headers);
      fs.createReadStream(filePath).pipe(res);
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Safety fallback: if launched with --auto-exit but browser never connected within 45s
  if (autoExit) {
    setTimeout(() => {
      if (!hadClient && sseClients.size === 0) {
        server.close(() => process.exit(0));
      }
    }, 45_000).unref();
  }

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : port;
      resolve({ server, port: actualPort, url: `http://${HOST}:${actualPort}` });
    });
  });
}

// Allow direct CLI execution: `node src/server/http-server.mjs [--port 17865] [--auto-exit]`
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const portIdx = process.argv.indexOf('--port');
  const cliPort = portIdx >= 0 ? Number(process.argv[portIdx + 1]) : undefined;
  startDashboardServer({ port: cliPort })
    .then(({ url }) => {
      console.log(`AI Agent Token Dashboard running at ${url}`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

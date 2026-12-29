import fs from 'node:fs';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { startDashboardServer } from './server/http-server.mjs';
import { EDGE_PROFILE_DIR, ensureDir } from './core/utils.mjs';

const PREFERRED_PORT = Number(process.env.PORT || 17865);
const HOST = '127.0.0.1';

function findEdgePath() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function probeExistingServer(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: HOST, port, path: '/api/health', timeout: 800 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            resolve(json?.app === 'agent-token-dashboard');
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function openEdgeAppWindow(url) {
  const edgePath = findEdgePath();
  ensureDir(EDGE_PROFILE_DIR);

  if (edgePath) {
    const args = [
      `--app=${url}`,
      `--user-data-dir=${EDGE_PROFILE_DIR}`,
      '--window-size=1260,880',
      '--no-first-run',
      '--no-default-browser-check',
    ];
    const child = spawn(edgePath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    });
    child.unref();
    return true;
  }

  // Fallback to system default browser if Edge is unavailable
  const fallback = spawn('cmd', ['/c', 'start', '', url], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  fallback.unref();
  return false;
}

async function main() {
  // Reuse existing dashboard server if already running
  const alreadyUp = await probeExistingServer(PREFERRED_PORT);
  if (alreadyUp) {
    openEdgeAppWindow(`http://${HOST}:${PREFERRED_PORT}`);
    return;
  }

  let serverInfo;
  try {
    serverInfo = await startDashboardServer({
      port: PREFERRED_PORT,
      autoExit: true,
      graceMs: 3500,
    });
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      // Fallback to an ephemeral port if preferred port is taken by another program
      serverInfo = await startDashboardServer({
        port: 0,
        autoExit: true,
        graceMs: 3500,
      });
    } else {
      throw err;
    }
  }

  openEdgeAppWindow(serverInfo.url);
}

main().catch((err) => {
  console.error('Launcher error:', err);
  process.exit(1);
});

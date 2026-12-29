import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalizeModelName,
  cleanTitle,
  parseTimestampMs,
  safeNonNegInt,
  walkFiles,
} from '../core/utils.mjs';

export function getCodexDir() {
  return process.env.CODEX_DATA_DIR || path.join(os.homedir(), '.codex');
}

function readCodexThreadsMeta(codexDir, warnings) {
  const byId = new Map();
  const byRollout = new Map();
  const dbPath = path.join(codexDir, 'state_5.sqlite');
  if (!fs.existsSync(dbPath)) return { byId, byRollout };

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare('SELECT id, rollout_path, title, model, created_at, updated_at FROM threads')
      .all();
    for (const row of rows) {
      const meta = {
        id: row.id,
        title: cleanTitle(row.title || ''),
        model: row.model || '',
        createdAt: parseTimestampMs(row.created_at, 0),
        updatedAt: parseTimestampMs(row.updated_at, 0),
      };
      if (row.id) byId.set(row.id, meta);
      if (row.rollout_path) byRollout.set(path.normalize(row.rollout_path).toLowerCase(), meta);
    }
  } catch (err) {
    warnings.push(
      `Codex state_5.sqlite 暂不可读 (${err instanceof Error ? err.message : String(err)})`
    );
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
  return { byId, byRollout };
}

export function collectCodex(options = {}) {
  const codexDir = options.dataDir || getCodexDir();
  const warnings = [];
  const sessionsDir = path.join(codexDir, 'sessions');

  if (!fs.existsSync(codexDir)) {
    return { ok: true, available: false, sessions: [], records: [], warnings };
  }

  const { byRollout } = readCodexThreadsMeta(codexDir, warnings);
  const files = walkFiles(sessionsDir, (_full, name) => name.endsWith('.jsonl'));
  const sessions = [];
  const records = [];
  let fileErrors = 0;

  for (const filePath of files) {
    let content;
    let mtimeMs;
    try {
      content = fs.readFileSync(filePath, 'utf8');
      mtimeMs = Math.round(fs.statSync(filePath).mtimeMs);
    } catch (err) {
      fileErrors += 1;
      warnings.push(
        `Codex 读取 ${path.basename(filePath)} 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      continue;
    }

    const fileStem = path.basename(filePath, '.jsonl');
    const threadMeta = byRollout.get(path.normalize(filePath).toLowerCase());
    let sessionId = threadMeta?.id || fileStem;
    let title = threadMeta?.title || '';
    let currentModel = threadMeta?.model || 'Codex';

    let prevTotalIn = 0;
    let prevTotalCached = 0;
    let prevTotalOut = 0;
    let prevTotalReason = 0;
    let firstTs = Number.MAX_SAFE_INTEGER;
    let lastTs = 0;
    let sessionRecCount = 0;

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      if (obj.type === 'session_meta' && obj.payload) {
        if (typeof obj.payload.id === 'string' && obj.payload.id) sessionId = obj.payload.id;
        if (typeof obj.payload.model === 'string' && obj.payload.model) currentModel = obj.payload.model;
      }
      if (obj.type === 'turn_context' && obj.payload?.model) {
        currentModel = obj.payload.model;
      }
      if (!title && obj.type === 'event_msg' && obj.payload?.type === 'user_message' && obj.payload?.message) {
        title = cleanTitle(obj.payload.message);
      }

      if (obj.type !== 'event_msg' || obj.payload?.type !== 'token_count') continue;
      const info = obj.payload.info;
      if (!info || typeof info !== 'object') continue;

      let rawIn = 0;
      let cachedIn = 0;
      let rawOut = 0;
      let reasoning = 0;

      if (info.last_token_usage && typeof info.last_token_usage === 'object') {
        const u = info.last_token_usage;
        rawIn = safeNonNegInt(u.input_tokens ?? 0);
        cachedIn = safeNonNegInt(u.cached_input_tokens ?? 0);
        rawOut = safeNonNegInt(u.output_tokens ?? 0);
        reasoning = safeNonNegInt(u.reasoning_output_tokens ?? 0);
      } else if (info.total_token_usage && typeof info.total_token_usage === 'object') {
        const t = info.total_token_usage;
        const totIn = safeNonNegInt(t.input_tokens ?? 0);
        const totCached = safeNonNegInt(t.cached_input_tokens ?? 0);
        const totOut = safeNonNegInt(t.output_tokens ?? 0);
        const totReason = safeNonNegInt(t.reasoning_output_tokens ?? 0);
        rawIn = Math.max(0, totIn - prevTotalIn);
        cachedIn = Math.max(0, totCached - prevTotalCached);
        rawOut = Math.max(0, totOut - prevTotalOut);
        reasoning = Math.max(0, totReason - prevTotalReason);
        prevTotalIn = Math.max(prevTotalIn, totIn);
        prevTotalCached = Math.max(prevTotalCached, totCached);
        prevTotalOut = Math.max(prevTotalOut, totOut);
        prevTotalReason = Math.max(prevTotalReason, totReason);
      } else {
        continue;
      }

      const input = Math.max(0, rawIn - cachedIn);
      const output = Math.max(rawOut, reasoning);
      if (input === 0 && cachedIn === 0 && output === 0) continue;

      const timestampMs = parseTimestampMs(obj.timestamp, mtimeMs);
      if (timestampMs < firstTs) firstTs = timestampMs;
      if (timestampMs > lastTs) lastTs = timestampMs;
      sessionRecCount += 1;

      records.push({
        callKey: `${sessionId}:${i}`,
        sessionId,
        timestampMs,
        model: canonicalizeModelName(currentModel),
        input,
        cacheCreate: 0,
        cacheRead: cachedIn,
        output,
        thinking: reasoning,
        credit: 0,
      });
    }

    if (sessionRecCount > 0) {
      sessions.push({
        sessionId,
        title: title || `Codex 会话 ${sessionId.slice(0, 8)}`,
        isSubagent: false,
        parentSessionId: '',
        firstTs: firstTs === Number.MAX_SAFE_INTEGER ? 0 : firstTs,
        lastTs,
      });
    }
  }

  return {
    ok: fileErrors === 0,
    available: true,
    sessions,
    records,
    warnings,
  };
}

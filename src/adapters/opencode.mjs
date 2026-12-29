import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalizeModelName,
  cleanTitle,
  parseTimestampMs,
  safeNonNegInt,
} from '../core/utils.mjs';

export function getOpenCodeDbPath() {
  return (
    process.env.OPENCODE_DB_PATH ||
    path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db')
  );
}

function extractModelId(rawModel) {
  if (!rawModel) return '';
  if (typeof rawModel === 'string') {
    const trimmed = rawModel.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        return parsed.id || parsed.modelID || '';
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  if (typeof rawModel === 'object') {
    return rawModel.id || rawModel.modelID || '';
  }
  return '';
}

export function collectOpenCode(options = {}) {
  const dbPath = options.dbPath || getOpenCodeDbPath();
  const warnings = [];

  if (!fs.existsSync(dbPath)) {
    return { ok: true, available: false, sessions: [], records: [], warnings };
  }

  let db = null;
  try {
    // Strictly read-only, strictly whitelisted tables (session_v2 & session_message ONLY;
    // never touch account or credential tables).
    db = new DatabaseSync(dbPath, { readOnly: true });

    const sessionMeta = new Map();
    const sessionRows = db
      .prepare(
        `SELECT id, parent_id, title, model, time_created, time_updated
         FROM session_v2`
      )
      .all();

    for (const row of sessionRows) {
      if (!row || typeof row.id !== 'string') continue;
      sessionMeta.set(row.id, {
        sessionId: row.id,
        title: cleanTitle(row.title || '') || `会话 ${row.id.slice(0, 10)}`,
        isSubagent: Boolean(row.parent_id),
        parentSessionId: row.parent_id || '',
        defaultModel: extractModelId(row.model),
        firstTs: parseTimestampMs(row.time_created, 0),
        lastTs: parseTimestampMs(row.time_updated, 0),
      });
    }

    const msgRows = db
      .prepare(
        `SELECT id, session_id, type, time_created, data
         FROM session_message
         ORDER BY time_created ASC`
      )
      .all();

    const records = [];
    const activeSessions = new Map();

    for (const row of msgRows) {
      if (!row || !row.data) continue;
      let d;
      try {
        d = JSON.parse(row.data);
      } catch {
        continue;
      }

      const tok = d?.tokens;
      if (!tok || typeof tok !== 'object') continue;

      const input = safeNonNegInt(tok.input ?? 0);
      const cacheRead = safeNonNegInt(tok.cache?.read ?? 0);
      const cacheCreate = safeNonNegInt(tok.cache?.write ?? 0);
      const rawOutput = safeNonNegInt(tok.output ?? 0);
      const thinking = safeNonNegInt(tok.reasoning ?? 0);

      // Verified against local opencode.db: tokens.output excludes tokens.reasoning
      const output = rawOutput + thinking;
      if (input === 0 && cacheRead === 0 && cacheCreate === 0 && output === 0) continue;

      const sid = row.session_id;
      const meta = sessionMeta.get(sid);
      const modelRaw = extractModelId(d.model) || d.modelID || meta?.defaultModel || '未知模型';
      const timestampMs = parseTimestampMs(row.time_created, meta?.firstTs || Date.now());

      records.push({
        callKey: row.id,
        sessionId: sid,
        timestampMs,
        model: canonicalizeModelName(modelRaw),
        input,
        cacheCreate,
        cacheRead,
        output,
        thinking,
        credit: 0,
      });

      if (!activeSessions.has(sid)) {
        activeSessions.set(sid, {
          sessionId: sid,
          title: meta?.title || `会话 ${String(sid).slice(0, 10)}`,
          isSubagent: Boolean(meta?.isSubagent),
          parentSessionId: meta?.parentSessionId || '',
          firstTs: timestampMs,
          lastTs: timestampMs,
        });
      } else {
        const s = activeSessions.get(sid);
        if (timestampMs < s.firstTs) s.firstTs = timestampMs;
        if (timestampMs > s.lastTs) s.lastTs = timestampMs;
      }
    }

    return {
      ok: true,
      available: true,
      sessions: Array.from(activeSessions.values()),
      records,
      warnings,
    };
  } catch (err) {
    warnings.push(
      `OpenCode 读取 opencode.db 失败: ${err instanceof Error ? err.message : String(err)}`
    );
    return { ok: false, available: true, sessions: [], records: [], warnings };
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }
}

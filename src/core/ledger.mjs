import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDir, LEDGER_PATH } from './utils.mjs';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS sessions (
  agent TEXT NOT NULL,
  session_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  is_subagent INTEGER NOT NULL DEFAULT 0,
  parent_session_id TEXT NOT NULL DEFAULT '',
  first_ts INTEGER NOT NULL DEFAULT 0,
  last_ts INTEGER NOT NULL DEFAULT 0,
  active_in_source INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (agent, session_id)
);

CREATE TABLE IF NOT EXISTS usage_records (
  agent TEXT NOT NULL,
  call_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  timestamp_ms INTEGER NOT NULL,
  model TEXT NOT NULL,
  input INTEGER NOT NULL DEFAULT 0,
  cache_create INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  thinking INTEGER NOT NULL DEFAULT 0,
  credit REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (agent, call_key)
);

CREATE INDEX IF NOT EXISTS idx_usage_agent_ts ON usage_records(agent, timestamp_ms);
CREATE INDEX IF NOT EXISTS idx_usage_agent_session ON usage_records(agent, session_id);

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openLedger(dbPath = LEDGER_PATH) {
  ensureDir(path.dirname(dbPath));
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec(SCHEMA_SQL);
  return db;
}

/**
 * Idempotently sync a single agent's collected sessions & call records into the ledger.
 * Never deletes historical records; instead marks missing host sessions as active_in_source = 0
 * so deleted host conversations stay permanently preserved with an "archived" indicator.
 */
export function syncAgentToLedger(db, agentId, sessions, records, options = {}) {
  const now = Date.now();
  const markMissingAsArchived = options.markMissingAsArchived !== false;

  const upsertSession = db.prepare(`
    INSERT INTO sessions (
      agent, session_id, title, is_subagent, parent_session_id,
      first_ts, last_ts, active_in_source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    ON CONFLICT(agent, session_id) DO UPDATE SET
      title = CASE WHEN excluded.title != '' THEN excluded.title ELSE sessions.title END,
      is_subagent = excluded.is_subagent,
      parent_session_id = CASE WHEN excluded.parent_session_id != '' THEN excluded.parent_session_id ELSE sessions.parent_session_id END,
      first_ts = CASE
        WHEN sessions.first_ts = 0 THEN excluded.first_ts
        WHEN excluded.first_ts = 0 THEN sessions.first_ts
        ELSE MIN(sessions.first_ts, excluded.first_ts)
      END,
      last_ts = MAX(sessions.last_ts, excluded.last_ts),
      active_in_source = 1,
      updated_at = excluded.updated_at
  `);

  const upsertRecord = db.prepare(`
    INSERT INTO usage_records (
      agent, call_key, session_id, timestamp_ms, model,
      input, cache_create, cache_read, output, thinking, credit
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(agent, call_key) DO UPDATE SET
      session_id = excluded.session_id,
      timestamp_ms = CASE WHEN excluded.timestamp_ms > 0 THEN excluded.timestamp_ms ELSE usage_records.timestamp_ms END,
      model = CASE WHEN excluded.model != '' AND excluded.model != '未知模型' THEN excluded.model ELSE usage_records.model END,
      input = MAX(usage_records.input, excluded.input),
      cache_create = MAX(usage_records.cache_create, excluded.cache_create),
      cache_read = MAX(usage_records.cache_read, excluded.cache_read),
      output = MAX(usage_records.output, excluded.output),
      thinking = MAX(usage_records.thinking, excluded.thinking),
      credit = MAX(usage_records.credit, excluded.credit)
  `);

  const existingBefore = db
    .prepare('SELECT COUNT(*) AS cnt FROM usage_records WHERE agent = ?')
    .get(agentId).cnt;

  db.exec('BEGIN IMMEDIATE');
  try {
    // First mark all existing sessions for this agent as potentially archived
    // if the source scan succeeded; active ones will be flipped back to 1 below.
    if (markMissingAsArchived) {
      db.prepare('UPDATE sessions SET active_in_source = 0 WHERE agent = ?').run(agentId);
    }

    for (const s of sessions) {
      upsertSession.run(
        agentId,
        s.sessionId,
        s.title || '',
        s.isSubagent ? 1 : 0,
        s.parentSessionId || '',
        s.firstTs || 0,
        s.lastTs || 0,
        now
      );
    }

    for (const r of records) {
      upsertRecord.run(
        agentId,
        r.callKey,
        r.sessionId,
        r.timestampMs,
        r.model || '未知模型',
        r.input || 0,
        r.cacheCreate || 0,
        r.cacheRead || 0,
        r.output || 0,
        r.thinking || 0,
        r.credit || 0
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback error
    }
    throw err;
  }

  const existingAfter = db
    .prepare('SELECT COUNT(*) AS cnt FROM usage_records WHERE agent = ?')
    .get(agentId).cnt;

  return {
    agent: agentId,
    scannedRecords: records.length,
    totalInLedger: existingAfter,
    newlyAdded: Math.max(0, existingAfter - existingBefore),
  };
}

export function setSyncMeta(db, key, value) {
  db.prepare(`
    INSERT INTO sync_meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, typeof value === 'string' ? value : JSON.stringify(value));
}

export function getSyncMeta(db, key) {
  const row = db.prepare('SELECT value FROM sync_meta WHERE key = ?').get(key);
  return row ? row.value : null;
}

export function readLedgerData(db) {
  const sessions = db
    .prepare(`
      SELECT agent, session_id, title, is_subagent, parent_session_id,
             first_ts, last_ts, active_in_source, updated_at
      FROM sessions
    `)
    .all();

  const records = db
    .prepare(`
      SELECT agent, call_key, session_id, timestamp_ms, model,
             input, cache_create, cache_read, output, thinking, credit
      FROM usage_records
      ORDER BY timestamp_ms ASC
    `)
    .all();

  const lastSyncAt = getSyncMeta(db, 'last_sync_at');
  return { sessions, records, lastSyncAt };
}

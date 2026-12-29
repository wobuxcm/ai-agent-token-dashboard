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

export function getAntigravityDir() {
  return process.env.ANTIGRAVITY_DATA_DIR || path.join(os.homedir(), '.gemini', 'antigravity');
}

// Lightweight zero-dependency protobuf wire reader
function decodeProtoFields(buf) {
  const fields = [];
  let pos = 0;
  const len = buf.length;
  while (pos < len) {
    let key = 0n;
    let shift = 0n;
    while (pos < len) {
      const b = buf[pos++];
      key |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7n;
      if (shift > 63n) return null;
    }
    const fieldNum = Number(key >> 3n);
    const wireType = Number(key & 7n);
    if (wireType === 0) {
      let val = 0n;
      let s = 0n;
      while (pos < len) {
        const b = buf[pos++];
        val |= BigInt(b & 0x7f) << s;
        if ((b & 0x80) === 0) break;
        s += 7n;
        if (s > 70n) return null;
      }
      fields.push({ f: fieldNum, w: 0, v: val });
    } else if (wireType === 2) {
      let byteLen = 0n;
      let s = 0n;
      while (pos < len) {
        const b = buf[pos++];
        byteLen |= BigInt(b & 0x7f) << s;
        if ((b & 0x80) === 0) break;
        s += 7n;
        if (s > 63n) return null;
      }
      const n = Number(byteLen);
      if (n < 0 || pos + n > len) return null;
      fields.push({ f: fieldNum, w: 2, v: buf.subarray(pos, pos + n) });
      pos += n;
    } else if (wireType === 1) {
      if (pos + 8 > len) return null;
      pos += 8;
    } else if (wireType === 5) {
      if (pos + 4 > len) return null;
      pos += 4;
    } else {
      return null;
    }
  }
  return fields;
}

function parseGenMetadataBlob(buf) {
  const top = decodeProtoFields(buf);
  if (!top) return null;

  let modelFromCfg = '';
  const f3 = top.find((x) => x.f === 3 && x.w === 2);
  if (f3) {
    const cfg = decodeProtoFields(f3.v);
    const f28 = cfg?.find((x) => x.f === 28 && x.w === 2);
    if (f28) modelFromCfg = f28.v.toString('utf8').trim();
  }

  const f1 = top.find((x) => x.f === 1 && x.w === 2);
  if (!f1) return null;
  const inner = decodeProtoFields(f1.v);
  if (!inner) return null;

  const f4 = inner.find((x) => x.f === 4 && x.w === 2);
  if (!f4) return null;
  const usage = decodeProtoFields(f4.v);
  if (!usage) return null;

  const getInt = (num) => {
    const hit = usage.find((x) => x.f === num && x.w === 0);
    return hit ? safeNonNegInt(Number(hit.v)) : 0;
  };

  const input = getInt(2);
  const output = getInt(3);
  const cacheCreate = getInt(4);
  const cacheRead = getInt(5);
  const thinking = getInt(9);

  if (input === 0 && cacheCreate === 0 && cacheRead === 0 && output === 0) {
    return null;
  }

  const f19 = inner.find((x) => x.f === 19 && x.w === 2);
  const f21 = inner.find((x) => x.f === 21 && x.w === 2);
  const baseModel = f19 ? f19.v.toString('utf8').trim() : '';
  const displayName = f21 ? f21.v.toString('utf8').trim() : '';

  let lastStepIndex = -1;
  for (const kvField of inner) {
    if (kvField.f !== 20 || kvField.w !== 2) continue;
    const kv = decodeProtoFields(kvField.v);
    const k = kv?.find((x) => x.f === 1 && x.w === 2)?.v.toString('utf8');
    if (k === 'last_step_index') {
      const v = kv?.find((x) => x.f === 2 && x.w === 2)?.v.toString('utf8');
      const parsed = Number(v);
      if (Number.isInteger(parsed) && parsed >= 0) {
        lastStepIndex = parsed;
      }
    }
  }

  const model = canonicalizeModelName(displayName || modelFromCfg || baseModel);

  return {
    input,
    cacheCreate,
    cacheRead,
    output: Math.max(output, thinking),
    thinking,
    model,
    lastStepIndex,
  };
}

function parseStepMetaTimestamps(buf) {
  const fields = decodeProtoFields(buf);
  if (!fields) return null;

  let epochSec = null;
  const f1 = fields.find((x) => x.f === 1 && x.w === 2);
  if (f1) {
    const ts = decodeProtoFields(f1.v);
    const secField = ts?.find((x) => x.f === 1 && x.w === 0);
    if (secField) {
      const sec = Number(secField.v);
      if (Number.isFinite(sec) && sec > 1_500_000_000 && sec < 4_000_000_000) {
        epochSec = sec;
      }
    }
  }

  let genIdx = null;
  const f20 = fields.find((x) => x.f === 20 && x.w === 2);
  if (f20) {
    const ref = decodeProtoFields(f20.v);
    const gField = ref?.find((x) => x.f === 3 && x.w === 0);
    if (gField) genIdx = Number(gField.v);
  }

  return { epochSec, genIdx };
}

function readSessionFromConversationDb(conversationId, dbPath, warnings) {
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC').all();
    if (!genRows || genRows.length === 0) return [];

    const genIdxToEpoch = new Map();
    const stepIdxToEpoch = new Map();
    let fallbackEpoch = null;

    const stepRows = db
      .prepare('SELECT idx, metadata FROM steps WHERE metadata IS NOT NULL')
      .all();

    for (const sr of stepRows) {
      if (!sr.metadata) continue;
      const parsed = parseStepMetaTimestamps(Buffer.from(sr.metadata));
      if (!parsed || parsed.epochSec === null) continue;
      stepIdxToEpoch.set(sr.idx, parsed.epochSec);
      if (parsed.genIdx !== null && !genIdxToEpoch.has(parsed.genIdx)) {
        genIdxToEpoch.set(parsed.genIdx, parsed.epochSec);
      }
      if (fallbackEpoch === null || parsed.epochSec > fallbackEpoch) {
        fallbackEpoch = parsed.epochSec;
      }
    }

    const mtimeMs = Math.round(fs.statSync(dbPath).mtimeMs);
    const records = [];
    let lastKnownEpoch = fallbackEpoch;

    for (const gr of genRows) {
      if (!gr.data) continue;
      const parsed = parseGenMetadataBlob(Buffer.from(gr.data));
      if (!parsed) continue;

      let epochSec = genIdxToEpoch.get(gr.idx) ?? null;
      if (epochSec === null && parsed.lastStepIndex >= 0) {
        epochSec =
          stepIdxToEpoch.get(parsed.lastStepIndex + 1) ??
          stepIdxToEpoch.get(parsed.lastStepIndex) ??
          null;
      }
      if (epochSec === null) {
        epochSec = lastKnownEpoch;
      } else {
        lastKnownEpoch = epochSec;
      }

      const timestampMs = epochSec !== null ? epochSec * 1000 : mtimeMs;
      records.push({
        callKey: `db:${conversationId}:${gr.idx}`,
        sessionId: conversationId,
        timestampMs,
        model: parsed.model,
        input: parsed.input,
        cacheCreate: parsed.cacheCreate,
        cacheRead: parsed.cacheRead,
        output: parsed.output,
        thinking: parsed.thinking,
        credit: 0,
      });
    }
    return records;
  } catch (err) {
    warnings.push(
      `Antigravity 读取 ${path.basename(dbPath)} 失败: ${err instanceof Error ? err.message : String(err)}`
    );
    return null;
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

function readTranscriptInfo(conversationId, transcriptPath) {
  if (!fs.existsSync(transcriptPath)) {
    return { fallbackTitle: '', records: [] };
  }
  const mtimeMs = Math.round(fs.statSync(transcriptPath).mtimeMs);
  const lines = fs.readFileSync(transcriptPath, 'utf8').split(/\r?\n/);
  let fallbackTitle = '';
  const records = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (!fallbackTitle && obj.type === 'USER_INPUT' && typeof obj.content === 'string') {
      fallbackTitle = cleanTitle(obj.content);
    }

    const hasTokenField =
      typeof obj.input_tokens === 'number' ||
      typeof obj.output_tokens === 'number' ||
      typeof obj.cache_read_tokens === 'number';
    if (!hasTokenField) continue;

    const input = safeNonNegInt(obj.input_tokens);
    const cacheRead = safeNonNegInt(obj.cache_read_tokens);
    const output = safeNonNegInt(obj.output_tokens);
    if (input === 0 && cacheRead === 0 && output === 0) continue;

    records.push({
      callKey: `tr:${conversationId}:${i}`,
      sessionId: conversationId,
      timestampMs: parseTimestampMs(obj.created_at, mtimeMs),
      model: canonicalizeModelName(typeof obj.model === 'string' ? obj.model : '未知模型'),
      input,
      cacheCreate: 0,
      cacheRead,
      output,
      thinking: 0,
      credit: 0,
    });
  }

  return { fallbackTitle, records };
}

function readSummaries(antigravityDir, warnings) {
  const map = new Map();
  const dbPath = path.join(antigravityDir, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return map;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        `SELECT conversation_id, title, parent_conversation_id, nesting_depth, agent_name
         FROM conversation_summaries`
      )
      .all();

    for (const row of rows) {
      if (!row || typeof row.conversation_id !== 'string') continue;
      map.set(row.conversation_id, {
        title: typeof row.title === 'string' ? row.title.trim() : '',
        parentId: typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : '',
        nestingDepth: typeof row.nesting_depth === 'number' ? row.nesting_depth : 0,
        agentName: typeof row.agent_name === 'string' ? row.agent_name.trim() : '',
      });
    }
  } catch (err) {
    warnings.push(
      `Antigravity conversation_summaries.db 暂不可读 (${err instanceof Error ? err.message : String(err)})`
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
  return map;
}

function readSingleSummary(antigravityDir, conversationId, warnings) {
  const map = new Map();
  const dbPath = path.join(antigravityDir, 'conversation_summaries.db');
  if (!fs.existsSync(dbPath)) return map;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const stmt = db.prepare(
      `SELECT conversation_id, title, parent_conversation_id, nesting_depth, agent_name
       FROM conversation_summaries
       WHERE conversation_id = ?`
    );
    const row = stmt.get(conversationId);
    if (row && typeof row.conversation_id === 'string') {
      const parentId =
        typeof row.parent_conversation_id === 'string' ? row.parent_conversation_id.trim() : '';
      map.set(row.conversation_id, {
        title: typeof row.title === 'string' ? row.title.trim() : '',
        parentId,
        nestingDepth: typeof row.nesting_depth === 'number' ? row.nesting_depth : 0,
        agentName: typeof row.agent_name === 'string' ? row.agent_name.trim() : '',
      });
      if (parentId) {
        const pRow = stmt.get(parentId);
        if (pRow && typeof pRow.conversation_id === 'string') {
          map.set(pRow.conversation_id, {
            title: typeof pRow.title === 'string' ? pRow.title.trim() : '',
            parentId:
              typeof pRow.parent_conversation_id === 'string'
                ? pRow.parent_conversation_id.trim()
                : '',
            nestingDepth: typeof pRow.nesting_depth === 'number' ? pRow.nesting_depth : 0,
            agentName: typeof pRow.agent_name === 'string' ? pRow.agent_name.trim() : '',
          });
        }
      }
    }
  } catch (err) {
    warnings.push(
      `Antigravity conversation_summaries.db 暂不可读 (${err instanceof Error ? err.message : String(err)})`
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
  return map;
}

function readConversationEntry(cid, convDir, brainDir, summaries, warnings) {
  const dbPath = path.join(convDir, `${cid}.db`);
  const transcriptPath = path.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');

  let records = null;
  let fallbackTitle = '';
  let dbReadError = false;

  if (fs.existsSync(dbPath)) {
    records = readSessionFromConversationDb(cid, dbPath, warnings);
    if (records === null) dbReadError = true;
  }

  const meta = summaries.get(cid);
  const needsTranscript = !records || records.length === 0 || !meta?.title;
  if (needsTranscript && fs.existsSync(transcriptPath)) {
    try {
      const info = readTranscriptInfo(cid, transcriptPath);
      fallbackTitle = info.fallbackTitle;
      if (!records || records.length === 0) {
        records = info.records;
      }
    } catch {
      // ignore single transcript read error
    }
  }

  if (!records || records.length === 0) {
    return { session: null, records: [], dbReadError };
  }

  const isSubagent = Boolean(meta && (meta.parentId || meta.nestingDepth > 0));
  const parentTitle = meta?.parentId ? summaries.get(meta.parentId)?.title || '' : '';
  let title = meta?.title || '';
  if (!title && isSubagent) {
    if (meta?.agentName && parentTitle) title = `@${meta.agentName} · ${parentTitle}`;
    else if (meta?.agentName) title = `@${meta.agentName} (${cid.slice(0, 8)})`;
    else if (parentTitle) title = `子任务 · ${parentTitle}`;
  }
  if (!title) title = fallbackTitle || `会话 ${cid.slice(0, 8)}`;

  let firstTs = Number.MAX_SAFE_INTEGER;
  let lastTs = 0;
  for (const r of records) {
    if (r.timestampMs < firstTs) firstTs = r.timestampMs;
    if (r.timestampMs > lastTs) lastTs = r.timestampMs;
  }

  return {
    session: {
      sessionId: cid,
      title,
      isSubagent,
      parentSessionId: meta?.parentId || '',
      firstTs: firstTs === Number.MAX_SAFE_INTEGER ? 0 : firstTs,
      lastTs,
    },
    records,
    dbReadError,
  };
}

export function collectAntigravitySession(conversationId, options = {}) {
  const cid = typeof conversationId === 'string' ? conversationId.trim() : '';
  if (!cid || !/^[a-zA-Z0-9._-]+$/.test(cid) || cid.includes('..')) {
    return { ok: true, available: true, found: false, sessions: [], records: [], warnings: [] };
  }

  const dir = options.dataDir || getAntigravityDir();
  if (!fs.existsSync(dir)) {
    return { ok: true, available: false, found: false, sessions: [], records: [], warnings: [] };
  }

  const warnings = [];
  const convDir = path.join(dir, 'conversations');
  const brainDir = path.join(dir, 'brain');
  const summaries = readSingleSummary(dir, cid, warnings);
  const entry = readConversationEntry(cid, convDir, brainDir, summaries, warnings);

  if (!entry.session) {
    return {
      ok: !entry.dbReadError,
      available: true,
      found: false,
      sessions: [],
      records: [],
      warnings,
    };
  }

  return {
    ok: !entry.dbReadError,
    available: true,
    found: true,
    sessions: [entry.session],
    records: entry.records,
    warnings,
  };
}

export function collectAntigravity(options = {}) {
  const dir = options.dataDir || getAntigravityDir();
  const warnings = [];
  const convDir = path.join(dir, 'conversations');
  const brainDir = path.join(dir, 'brain');

  if (!fs.existsSync(dir)) {
    return { ok: true, available: false, sessions: [], records: [], warnings };
  }

  const summaries = readSummaries(dir, warnings);
  const conversationIds = new Set();

  if (fs.existsSync(convDir)) {
    for (const f of fs.readdirSync(convDir)) {
      if (f.endsWith('.db')) conversationIds.add(f.slice(0, -3));
    }
  }
  if (fs.existsSync(brainDir)) {
    for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const tp = path.join(brainDir, entry.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (fs.existsSync(tp)) conversationIds.add(entry.name);
    }
  }

  const sessions = [];
  const allRecords = [];
  let dbReadErrors = 0;

  for (const cid of conversationIds) {
    const entry = readConversationEntry(cid, convDir, brainDir, summaries, warnings);
    if (entry.dbReadError) dbReadErrors += 1;
    if (!entry.session) continue;
    sessions.push(entry.session);
    for (const r of entry.records) {
      allRecords.push(r);
    }
  }

  return {
    ok: dbReadErrors === 0,
    available: true,
    sessions,
    records: allRecords,
    warnings,
  };
}

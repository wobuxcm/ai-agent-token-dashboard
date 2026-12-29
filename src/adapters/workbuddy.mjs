import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalizeModelName,
  cleanTitle,
  parseTimestampMs,
  safeNonNegFloat,
  safeNonNegInt,
  walkFiles,
} from '../core/utils.mjs';

export function getWorkBuddyDir() {
  return process.env.WORKBUDDY_DATA_DIR || path.join(os.homedir(), '.workbuddy');
}

function readWorkBuddySessionMeta(wbDir, warnings) {
  const map = new Map();
  const dbPath = path.join(wbDir, 'workbuddy.db');
  if (!fs.existsSync(dbPath)) return map;

  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare('SELECT id, title, custom_title, created_at, updated_at FROM sessions')
      .all();
    for (const row of rows) {
      if (!row || typeof row.id !== 'string') continue;
      const custom = typeof row.custom_title === 'string' ? row.custom_title.trim() : '';
      const raw = typeof row.title === 'string' ? row.title.trim() : '';
      map.set(row.id, {
        title: custom || raw,
        createdAt: typeof row.created_at === 'number' ? row.created_at : 0,
        updatedAt: typeof row.updated_at === 'number' ? row.updated_at : 0,
      });
    }
  } catch (err) {
    warnings.push(
      `WorkBuddy workbuddy.db 暂不可读 (${err instanceof Error ? err.message : String(err)})`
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

function extractUserText(obj) {
  const content = obj?.message?.content ?? obj?.content;
  if (typeof content === 'string') return cleanTitle(content);
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && typeof part.text === 'string' && part.text.trim()) {
        return cleanTitle(part.text);
      }
    }
  }
  return '';
}

function parseUsageFields(obj) {
  const ru = obj?.providerData?.rawUsage;
  if (ru && typeof ru === 'object') {
    const cacheRead = safeNonNegInt(
      ru.prompt_cache_hit_tokens ??
        ru.prompt_tokens_details?.cached_tokens ??
        ru.cache_read_input_tokens ??
        ru.cached_tokens ??
        0
    );
    const cacheCreate = safeNonNegInt(
      ru.prompt_cache_write_tokens ?? ru.cache_creation_input_tokens ?? 0
    );
    let input = 0;
    if (typeof ru.prompt_cache_miss_tokens === 'number' && ru.prompt_cache_miss_tokens >= 0) {
      input = safeNonNegInt(ru.prompt_cache_miss_tokens);
    } else {
      const promptTotal = safeNonNegInt(ru.prompt_tokens ?? ru.input_tokens ?? 0);
      input = Math.max(0, promptTotal - cacheRead - cacheCreate);
    }
    const rawOutput = safeNonNegInt(ru.completion_tokens ?? ru.output_tokens ?? 0);
    const thinking = safeNonNegInt(
      ru.completion_thinking_tokens ?? ru.completion_tokens_details?.reasoning_tokens ?? 0
    );
    const output = Math.max(rawOutput, thinking);
    const credit = safeNonNegFloat(ru.credit ?? 0);

    return { input, cacheCreate, cacheRead, output, thinking, credit };
  }

  const u = obj?.message?.usage;
  if (u && typeof u === 'object') {
    const cacheRead = safeNonNegInt(u.cache_read_input_tokens ?? 0);
    const cacheCreate = safeNonNegInt(u.cache_creation_input_tokens ?? 0);
    const rawInput = safeNonNegInt(u.input_tokens ?? 0);
    // WorkBuddy message.usage.input_tokens includes cache_read_input_tokens
    const input = Math.max(0, rawInput - cacheRead - cacheCreate);
    const output = safeNonNegInt(u.output_tokens ?? 0);
    return { input, cacheCreate, cacheRead, output, thinking: 0, credit: 0 };
  }

  return null;
}

export function collectWorkBuddy(options = {}) {
  const dir = options.dataDir || getWorkBuddyDir();
  const warnings = [];
  const projectsDir = path.join(dir, 'projects');

  if (!fs.existsSync(projectsDir)) {
    return { ok: true, available: false, sessions: [], records: [], warnings };
  }

  const dbMeta = readWorkBuddySessionMeta(dir, warnings);
  const files = walkFiles(projectsDir, (_full, name) => name.endsWith('.jsonl'));

  const sessionMap = new Map();
  const dedupedRecords = new Map(); // callKey -> record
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
        `WorkBuddy 读取 ${path.basename(filePath)} 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      continue;
    }

    const fileStem = path.basename(filePath, '.jsonl');
    const lines = content.split(/\r?\n/);
    let fallbackTitle = '';

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      if (!fallbackTitle && (obj.type === 'user' || obj.message?.role === 'user')) {
        fallbackTitle = extractUserText(obj);
      }

      const usage = parseUsageFields(obj);
      if (!usage) continue;
      const sumTokens = usage.input + usage.cacheCreate + usage.cacheRead + usage.output;
      if (sumTokens === 0 && usage.credit === 0) continue;

      const sessionId =
        (typeof obj.sessionId === 'string' && obj.sessionId.trim()) || fileStem;
      const pd = obj.providerData || {};
      const messageId =
        (typeof pd.messageId === 'string' && pd.messageId.trim()) ||
        (typeof obj.id === 'string' && obj.id.trim()) ||
        `${fileStem}:${i}`;
      const callKey = `${sessionId}:${messageId}`;

      const model = canonicalizeModelName(
        pd.requestModelName || pd.model || obj.message?.model || '未知模型'
      );
      const timestampMs = parseTimestampMs(obj.timestamp, mtimeMs);

      const candidate = {
        callKey,
        sessionId,
        timestampMs,
        model,
        input: usage.input,
        cacheCreate: usage.cacheCreate,
        cacheRead: usage.cacheRead,
        output: usage.output,
        thinking: usage.thinking,
        credit: usage.credit,
      };

      const prev = dedupedRecords.get(callKey);
      if (!prev) {
        dedupedRecords.set(callKey, candidate);
      } else {
        const prevTot = prev.input + prev.cacheCreate + prev.cacheRead + prev.output;
        const nextTot = candidate.input + candidate.cacheCreate + candidate.cacheRead + candidate.output;
        if (nextTot > prevTot || candidate.credit > prev.credit) {
          dedupedRecords.set(callKey, candidate);
        }
      }

      if (!sessionMap.has(sessionId)) {
        const meta = dbMeta.get(sessionId);
        sessionMap.set(sessionId, {
          sessionId,
          title: meta?.title || fallbackTitle || '',
          isSubagent: false,
          parentSessionId: '',
          firstTs: timestampMs,
          lastTs: timestampMs,
        });
      } else {
        const s = sessionMap.get(sessionId);
        if (!s.title && fallbackTitle) s.title = fallbackTitle;
        if (timestampMs < s.firstTs) s.firstTs = timestampMs;
        if (timestampMs > s.lastTs) s.lastTs = timestampMs;
      }
    }
  }

  for (const s of sessionMap.values()) {
    if (!s.title) s.title = `会话 ${s.sessionId.slice(0, 8)}`;
  }

  return {
    ok: fileErrors === 0,
    available: true,
    sessions: Array.from(sessionMap.values()),
    records: Array.from(dedupedRecords.values()),
    warnings,
  };
}

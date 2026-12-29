import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  canonicalizeModelName,
  cleanTitle,
  parseTimestampMs,
  safeNonNegInt,
  walkFiles,
} from '../core/utils.mjs';

export function getClaudeCodeDir() {
  return process.env.CLAUDE_CODE_DATA_DIR || path.join(os.homedir(), '.claude', 'projects');
}

function extractUserTitle(obj) {
  if (obj.type !== 'user') return '';
  const content = obj?.message?.content ?? obj?.content;
  if (typeof content === 'string') {
    const t = cleanTitle(content);
    if (t && !t.startsWith('Caveat:') && !t.startsWith('This session is being continued')) {
      return t;
    }
    return '';
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      if (part && part.type === 'text' && typeof part.text === 'string') {
        const t = cleanTitle(part.text);
        if (t && !t.startsWith('Caveat:')) return t;
      }
    }
  }
  return '';
}

export function collectClaudeCode(options = {}) {
  const projectsDir = options.dataDir || getClaudeCodeDir();
  const warnings = [];

  if (!fs.existsSync(projectsDir)) {
    return { ok: true, available: false, sessions: [], records: [], warnings };
  }

  const files = walkFiles(projectsDir, (_full, name) => name.endsWith('.jsonl'));
  const sessionMap = new Map();
  const dedupedRecords = new Map();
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
        `Claude Code 读取 ${path.basename(filePath)} 失败: ${err instanceof Error ? err.message : String(err)}`
      );
      continue;
    }

    const fileStem = path.basename(filePath, '.jsonl');
    const isAgentFile = fileStem.startsWith('agent-');
    const lines = content.split(/\r?\n/);

    let title = '';
    let detectedSubagent = isAgentFile;
    let parentSessionId = '';
    const fileRecords = new Map(); // msgKey -> record

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || !line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }

      if (!title) {
        const candidateTitle = extractUserTitle(obj);
        if (candidateTitle) title = candidateTitle;
      }

      if (obj.isSidechain) detectedSubagent = true;
      if (isAgentFile && typeof obj.sessionId === 'string' && obj.sessionId !== fileStem) {
        parentSessionId = obj.sessionId;
      }

      const u = obj?.message?.usage;
      if (!u || typeof u !== 'object') continue;

      const rawModel = obj?.message?.model || '';
      if (rawModel === '<synthetic>') continue;

      const input = safeNonNegInt(u.input_tokens ?? 0);
      const cacheCreate = safeNonNegInt(u.cache_creation_input_tokens ?? 0);
      const cacheRead = safeNonNegInt(u.cache_read_input_tokens ?? 0);
      const rawOutput = safeNonNegInt(u.output_tokens ?? 0);
      const thinking = safeNonNegInt(u.output_tokens_details?.thinking_tokens ?? 0);
      const output = Math.max(rawOutput, thinking);

      if (input === 0 && cacheCreate === 0 && cacheRead === 0 && output === 0) continue;

      const sessionId = isAgentFile
        ? fileStem
        : (typeof obj.sessionId === 'string' && obj.sessionId.trim()) || fileStem;

      const dedupeId =
        (typeof obj.message?.id === 'string' && obj.message.id.trim()) ||
        (typeof obj.requestId === 'string' && obj.requestId.trim()) ||
        (typeof obj.uuid === 'string' && obj.uuid.trim()) ||
        `${fileStem}:${i}`;

      const callKey = `${sessionId}:${dedupeId}`;
      const timestampMs = parseTimestampMs(obj.timestamp, mtimeMs);
      const model = canonicalizeModelName(rawModel || '未知模型');

      const rec = {
        callKey,
        sessionId,
        timestampMs,
        model,
        input,
        cacheCreate,
        cacheRead,
        output,
        thinking,
        credit: 0,
      };

      const prev = fileRecords.get(callKey);
      if (!prev) {
        fileRecords.set(callKey, rec);
      } else {
        const prevTot = prev.input + prev.cacheCreate + prev.cacheRead + prev.output;
        const nextTot = rec.input + rec.cacheCreate + rec.cacheRead + rec.output;
        if (nextTot >= prevTot) {
          fileRecords.set(callKey, rec);
        }
      }
    }

    if (fileRecords.size === 0) continue;

    for (const [key, rec] of fileRecords.entries()) {
      const prev = dedupedRecords.get(key);
      if (!prev) {
        dedupedRecords.set(key, rec);
      } else {
        const prevTot = prev.input + prev.cacheCreate + prev.cacheRead + prev.output;
        const nextTot = rec.input + rec.cacheCreate + rec.cacheRead + rec.output;
        if (nextTot > prevTot) dedupedRecords.set(key, rec);
      }

      const sid = rec.sessionId;
      if (!sessionMap.has(sid)) {
        sessionMap.set(sid, {
          sessionId: sid,
          title: title || (detectedSubagent ? `子任务 · ${sid.slice(0, 10)}` : `会话 ${sid.slice(0, 8)}`),
          isSubagent: detectedSubagent,
          parentSessionId,
          firstTs: rec.timestampMs,
          lastTs: rec.timestampMs,
        });
      } else {
        const s = sessionMap.get(sid);
        if (rec.timestampMs < s.firstTs) s.firstTs = rec.timestampMs;
        if (rec.timestampMs > s.lastTs) s.lastTs = rec.timestampMs;
      }
    }
  }

  return {
    ok: fileErrors === 0,
    available: true,
    sessions: Array.from(sessionMap.values()),
    records: Array.from(dedupedRecords.values()),
    warnings,
  };
}

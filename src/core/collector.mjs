import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectAntigravity } from '../adapters/antigravity.mjs';
import { collectWorkBuddy } from '../adapters/workbuddy.mjs';
import { collectOpenCode } from '../adapters/opencode.mjs';
import { collectClaudeCode } from '../adapters/claude-code.mjs';
import { collectCodex } from '../adapters/codex.mjs';
import { getSyncMeta, openLedger, readLedgerData, setSyncMeta, syncAgentToLedger } from './ledger.mjs';
import { buildSnapshot } from './aggregator.mjs';
import { LEDGER_PATH } from './utils.mjs';

const ADAPTERS = [
  { id: 'workbuddy', name: 'WorkBuddy', collect: collectWorkBuddy },
  { id: 'antigravity', name: 'Antigravity', collect: collectAntigravity },
  { id: 'opencode', name: 'OpenCode', collect: collectOpenCode },
  { id: 'claude-code', name: 'Claude Code', collect: collectClaudeCode },
  { id: 'codex', name: 'Codex', collect: collectCodex },
];

function detectUnmanagedSources() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const statuses = [];

  // 1. 豆包工作 (agent_mode local sessions count, read-only directory scan)
  const doubaoSessionsDir = path.join(
    localAppData,
    'Doubao',
    'User Data',
    'Default',
    '.doubao',
    'agent_mode',
    'workspace',
    '.sessions'
  );
  if (fs.existsSync(doubaoSessionsDir)) {
    let taskCount = 0;
    try {
      taskCount = fs
        .readdirSync(doubaoSessionsDir, { withFileTypes: true })
        .filter((d) => d.isDirectory()).length;
    } catch {
      taskCount = 0;
    }
    statuses.push({
      id: 'doubao-work',
      name: '豆包工作',
      kind: 'partial',
      detail: `本地 ${taskCount} 个任务 · 日志无 Token 字段`,
    });
  }

  // 2. DSH (DeepSeek Harness Desktop)
  const dshDir = path.join(appData, '@deepseek-ai', 'dsh-desktop');
  if (fs.existsSync(dshDir)) {
    statuses.push({
      id: 'dsh',
      name: 'DSH',
      kind: 'cloud',
      detail: '纯云端托管 · 无本地日志',
    });
  }

  // 3. Trae CN
  const traeDir = path.join(appData, 'Trae CN');
  if (fs.existsSync(traeDir)) {
    statuses.push({
      id: 'trae-cn',
      name: 'Trae CN',
      kind: 'encrypted',
      detail: '本地库已加密 · 不可读',
    });
  }

  return statuses;
}

/**
 * Scan all supported local Agent sources (read-only), idempotently persist into
 * usage_ledger.sqlite, and return sync metrics + warnings.
 */
export function syncAllSources(options = {}) {
  const dbPath = options.ledgerPath || LEDGER_PATH;
  const db = openLedger(dbPath);
  const warnings = [];
  const syncResults = [];
  const sourceStatuses = [];

  try {
    for (const adapter of ADAPTERS) {
      let result;
      try {
        result = adapter.collect();
      } catch (err) {
        warnings.push(
          `${adapter.name} 采集异常: ${err instanceof Error ? err.message : String(err)}`
        );
        sourceStatuses.push({
          id: adapter.id,
          name: adapter.name,
          kind: 'error',
          detail: '本次扫描异常（已保留账本历史）',
        });
        continue;
      }

      if (result.warnings?.length) {
        warnings.push(...result.warnings);
      }

      if (!result.available) {
        sourceStatuses.push({
          id: adapter.id,
          name: adapter.name,
          kind: 'standby',
          detail: '未检测到本地目录',
        });
        continue;
      }

      const syncInfo = syncAgentToLedger(db, adapter.id, result.sessions, result.records, {
        markMissingAsArchived: result.ok,
      });
      syncResults.push(syncInfo);

      if (syncInfo.totalInLedger === 0) {
        sourceStatuses.push({
          id: adapter.id,
          name: adapter.name,
          kind: 'standby',
          detail: '已就绪 · 暂无记录',
        });
      } else {
        sourceStatuses.push({
          id: adapter.id,
          name: adapter.name,
          kind: 'active',
          detail: `${result.sessions.length} 现存会话 · 账本 ${syncInfo.totalInLedger.toLocaleString('zh-CN')} 条调用`,
        });
      }
    }

    const nowIso = new Date().toISOString();
    setSyncMeta(db, 'last_sync_at', nowIso);
    sourceStatuses.push(...detectUnmanagedSources());
    setSyncMeta(db, 'source_statuses', sourceStatuses);

    return {
      syncedAt: nowIso,
      syncResults,
      sourceStatuses,
      warnings,
    };
  } finally {
    db.close();
  }
}

export function collectAndBuildSnapshot(options = {}) {
  const dbPath = options.ledgerPath || LEDGER_PATH;
  const shouldSync = options.sync !== false;

  let sourceStatuses = [];
  let warnings = [];

  if (shouldSync) {
    const syncOut = syncAllSources({ ledgerPath: dbPath });
    sourceStatuses = syncOut.sourceStatuses;
    warnings = syncOut.warnings;
  }

  const db = openLedger(dbPath);
  try {
    if (!shouldSync) {
      const saved = getSyncMeta(db, 'source_statuses');
      if (saved) {
        try {
          sourceStatuses = JSON.parse(saved);
        } catch {
          sourceStatuses = detectUnmanagedSources();
        }
      } else {
        sourceStatuses = detectUnmanagedSources();
      }
    }
    const { sessions, records, lastSyncAt } = readLedgerData(db);
    return buildSnapshot({
      sessions,
      records,
      lastSyncAt,
      sourceStatuses,
      warnings,
      timeZone: options.timeZone,
      maxSessions: options.maxSessions,
    });
  } finally {
    db.close();
  }
}

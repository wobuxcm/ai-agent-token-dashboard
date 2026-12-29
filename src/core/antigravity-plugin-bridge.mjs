import { collectAntigravity, collectAntigravitySession } from '../adapters/antigravity.mjs';
import { getSyncMeta, openLedger, setSyncMeta, syncAgentToLedger } from './ledger.mjs';
import {
  computeStreaks,
  createDateFormatter,
  formatLocalDate,
  LEDGER_PATH,
  resolveTimeZone,
} from './utils.mjs';

const DEFAULT_MAX_SESSIONS = 120;

export function resolveLedgerPath(options = {}) {
  return options.ledgerPath || process.env.AGENT_LEDGER_PATH || LEDGER_PATH;
}

function createEmptyBucket() {
  return {
    input: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
    all: 0,
    uncached: 0,
    requests: 0,
  };
}

function addTokenCounts(target, input, cacheRead, output, thinking = 0) {
  target.input += input;
  target.cacheRead += cacheRead;
  target.output += output;
  target.thinking += thinking;
  target.all += input + cacheRead + output;
  target.uncached += input + output;
  target.requests += 1;
}

function updateAntigravitySourceStatus(db, activeSessionsCount, totalRecordsInLedger) {
  const raw = getSyncMeta(db, 'source_statuses');
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const detail =
      totalRecordsInLedger === 0
        ? '已就绪 · 暂无记录'
        : `${activeSessionsCount} 现存会话 · 账本 ${totalRecordsInLedger.toLocaleString('zh-CN')} 条调用`;
    let updated = false;
    for (const item of parsed) {
      if (item && item.id === 'antigravity') {
        item.kind = totalRecordsInLedger === 0 ? 'standby' : 'active';
        item.detail = detail;
        updated = true;
      }
    }
    if (updated) {
      setSyncMeta(db, 'source_statuses', parsed);
    }
  } catch {
    // non-fatal
  }
}

/**
 * Fast, single-session idempotent archive for Antigravity Stop hooks.
 * Never marks other sessions as archived because it only scans one conversationId.
 */
export function syncSingleAntigravitySession(conversationId, options = {}) {
  const collected = collectAntigravitySession(conversationId, {
    dataDir: options.antigravityDir || options.dataDir,
  });

  if (!collected.available || !collected.found || collected.records.length === 0) {
    return {
      synced: false,
      found: collected.found,
      scannedRecords: 0,
      newlyAdded: 0,
      totalInLedger: 0,
      warnings: collected.warnings || [],
    };
  }

  const dbPath = resolveLedgerPath(options);
  const db = openLedger(dbPath);
  try {
    const syncInfo = syncAgentToLedger(db, 'antigravity', collected.sessions, collected.records, {
      markMissingAsArchived: false,
    });
    setSyncMeta(db, 'antigravity_last_sync_at', new Date().toISOString());
    return {
      synced: true,
      found: true,
      scannedRecords: syncInfo.scannedRecords,
      newlyAdded: syncInfo.newlyAdded,
      totalInLedger: syncInfo.totalInLedger,
      warnings: collected.warnings || [],
    };
  } finally {
    db.close();
  }
}

/**
 * Sync all live Antigravity conversations into the shared anti-delete ledger without
 * scanning other agents or clobbering other agents' status metadata.
 */
export function syncAntigravityOnly(options = {}) {
  const collected = collectAntigravity({
    dataDir: options.antigravityDir || options.dataDir,
  });

  if (!collected.available) {
    return {
      available: false,
      ok: true,
      activeSessions: 0,
      scannedRecords: 0,
      newlyAdded: 0,
      totalInLedger: 0,
      warnings: collected.warnings || [],
    };
  }

  const dbPath = resolveLedgerPath(options);
  const db = openLedger(dbPath);
  try {
    const syncInfo = syncAgentToLedger(db, 'antigravity', collected.sessions, collected.records, {
      markMissingAsArchived: collected.ok,
    });
    setSyncMeta(db, 'antigravity_last_sync_at', new Date().toISOString());
    updateAntigravitySourceStatus(db, collected.sessions.length, syncInfo.totalInLedger);
    return {
      available: true,
      ok: collected.ok,
      activeSessions: collected.sessions.length,
      scannedRecords: syncInfo.scannedRecords,
      newlyAdded: syncInfo.newlyAdded,
      totalInLedger: syncInfo.totalInLedger,
      warnings: collected.warnings || [],
    };
  } finally {
    db.close();
  }
}

/**
 * Build a snapshot strictly matching the Antigravity `token-usage` plugin frontend schema,
 * backed by the shared anti-delete ledger (preserving deleted conversations as archived).
 */
export function collectAntigravityPluginSnapshot(options = {}) {
  const timeZone = resolveTimeZone(options.timeZone);
  const maxSessions =
    typeof options.maxSessions === 'number' && options.maxSessions > 0
      ? options.maxSessions
      : DEFAULT_MAX_SESSIONS;
  const shouldSync = options.sync !== false;
  const dbPath = resolveLedgerPath(options);

  const dateFormatter = createDateFormatter(timeZone);
  const now = new Date();
  const today = formatLocalDate(now, dateFormatter) || now.toISOString().slice(0, 10);
  const warnings = [];

  if (shouldSync) {
    try {
      const syncRes = syncAntigravityOnly({
        ledgerPath: dbPath,
        antigravityDir: options.antigravityDir || options.dataDir,
      });
      if (syncRes.warnings?.length) {
        warnings.push(...syncRes.warnings);
      }
    } catch (err) {
      warnings.push(
        `实时扫描异常，已回退展示账本历史数据 (${err instanceof Error ? err.message : String(err)})`
      );
    }
  }

  const db = openLedger(dbPath);
  let sessionRows = [];
  let recordRows = [];
  try {
    sessionRows = db
      .prepare(
        `SELECT session_id, title, is_subagent, parent_session_id, first_ts, last_ts, active_in_source
         FROM sessions
         WHERE agent = 'antigravity'`
      )
      .all();

    recordRows = db
      .prepare(
        `SELECT session_id, timestamp_ms, model, input, cache_create, cache_read, output, thinking
         FROM usage_records
         WHERE agent = 'antigravity'
         ORDER BY timestamp_ms ASC`
      )
      .all();
  } finally {
    db.close();
  }

  const sessionMetaMap = new Map();
  for (const row of sessionRows) {
    sessionMetaMap.set(row.session_id, row);
  }

  const dailyMap = new Map();
  const totals = createEmptyBucket();
  const sessionBuckets = new Map();

  for (const r of recordRows) {
    const cid = r.session_id;
    const tsMs = typeof r.timestamp_ms === 'number' && r.timestamp_ms > 0 ? r.timestamp_ms : now.getTime();
    const localDate = formatLocalDate(tsMs, dateFormatter);
    const dateKey = localDate || today;
    const isoTs = new Date(tsMs).toISOString();
    const model = r.model || '未知模型';

    // Fold cache_create into input so plugin bucket totals match desktop dashboard totals 100%.
    const input = (r.input || 0) + (r.cache_create || 0);
    const cacheRead = r.cache_read || 0;
    const output = r.output || 0;
    const thinking = r.thinking || 0;

    if (input === 0 && cacheRead === 0 && output === 0) continue;

    addTokenCounts(totals, input, cacheRead, output, thinking);

    let sb = sessionBuckets.get(cid);
    if (!sb) {
      sb = {
        totals: createEmptyBucket(),
        models: new Map(),
        byDate: new Map(),
        firstDate: '',
        lastDate: '',
        lastTimestamp: '',
      };
      sessionBuckets.set(cid, sb);
    }

    addTokenCounts(sb.totals, input, cacheRead, output, thinking);

    if (!sb.models.has(model)) {
      sb.models.set(model, createEmptyBucket());
    }
    addTokenCounts(sb.models.get(model), input, cacheRead, output, thinking);

    if (!sb.byDate.has(dateKey)) {
      sb.byDate.set(dateKey, createEmptyBucket());
    }
    addTokenCounts(sb.byDate.get(dateKey), input, cacheRead, output, thinking);

    if (!sb.firstDate || dateKey < sb.firstDate) sb.firstDate = dateKey;
    if (!sb.lastDate || dateKey > sb.lastDate) sb.lastDate = dateKey;
    if (!sb.lastTimestamp || isoTs > sb.lastTimestamp) sb.lastTimestamp = isoTs;

    if (!dailyMap.has(dateKey)) {
      dailyMap.set(dateKey, {
        date: dateKey,
        ...createEmptyBucket(),
        sessionIds: new Set(),
        models: new Map(),
      });
    }
    const dayEntry = dailyMap.get(dateKey);
    addTokenCounts(dayEntry, input, cacheRead, output, thinking);
    dayEntry.sessionIds.add(cid);
    if (!dayEntry.models.has(model)) {
      dayEntry.models.set(model, createEmptyBucket());
    }
    addTokenCounts(dayEntry.models.get(model), input, cacheRead, output, thinking);
  }

  const sessionsList = [];
  for (const [cid, sb] of sessionBuckets.entries()) {
    if (sb.totals.requests === 0) continue;
    const meta = sessionMetaMap.get(cid);
    const isSubagent = Boolean(meta && meta.is_subagent);
    const isArchived = Boolean(meta && meta.active_in_source === 0);
    const title = (meta && meta.title) || `会话 ${cid.slice(0, 8)}`;

    let primaryModel = '未知模型';
    let primaryModelTokens = -1;
    const modelsObj = {};
    for (const [m, stats] of sb.models.entries()) {
      modelsObj[m] = stats;
      if (stats.all > primaryModelTokens) {
        primaryModelTokens = stats.all;
        primaryModel = m;
      }
    }

    const byDateObj = {};
    for (const [d, stats] of sb.byDate.entries()) {
      byDateObj[d] = stats;
    }

    const totalPromptInput = sb.totals.input + sb.totals.cacheRead;
    sessionsList.push({
      id: cid,
      title,
      isSubagent,
      isArchived,
      parentId: meta?.parent_session_id || '',
      agentName: '',
      primaryModel,
      models: modelsObj,
      firstDate: sb.firstDate,
      lastDate: sb.lastDate,
      lastTimestamp: sb.lastTimestamp,
      byDate: byDateObj,
      ...sb.totals,
      cacheHitRate: totalPromptInput > 0 ? sb.totals.cacheRead / totalPromptInput : 0,
    });
  }

  sessionsList.sort((a, b) => b.all - a.all);

  const daily = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => {
      const modelsObj = {};
      for (const [m, stats] of entry.models.entries()) {
        modelsObj[m] = stats;
      }
      return {
        date: entry.date,
        input: entry.input,
        cacheRead: entry.cacheRead,
        output: entry.output,
        thinking: entry.thinking,
        all: entry.all,
        uncached: entry.uncached,
        requests: entry.requests,
        sessions: entry.sessionIds.size,
        models: modelsObj,
      };
    });

  const subagentSessions = sessionsList.filter((s) => s.isSubagent).length;
  const archivedSessionCount = sessionsList.filter((s) => s.isArchived).length;
  const activeSessionCount = sessionsList.length - archivedSessionCount;
  const streaks = computeStreaks(
    daily.map((d) => d.date),
    today
  );
  const totalPrompt = totals.input + totals.cacheRead;

  return {
    version: 2,
    ledgerBacked: true,
    generatedAt: now.toISOString(),
    timeZone,
    today,
    scannedFiles: sessionsList.length,
    totalSessionCount: sessionsList.length,
    activeSessionCount,
    archivedSessionCount,
    warnings,
    totals: {
      ...totals,
      sessions: sessionsList.length,
      subagentSessions,
      archivedSessions: archivedSessionCount,
      activeDays: daily.length,
      cacheHitRate: totalPrompt > 0 ? totals.cacheRead / totalPrompt : 0,
    },
    streaks,
    daily,
    sessions: sessionsList.slice(0, maxSessions),
  };
}

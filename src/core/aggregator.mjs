import {
  AGENT_CATALOG,
  AGENT_META_MAP,
  computeStreaks,
  createDateFormatter,
  formatLocalDate,
  resolveTimeZone,
} from './utils.mjs';

function createEmptyBucket() {
  return {
    input: 0,
    cacheCreate: 0,
    cacheRead: 0,
    output: 0,
    thinking: 0,
    all: 0,
    uncached: 0,
    requests: 0,
    credit: 0,
  };
}

function addRecordToBucket(bucket, rec) {
  const newInput = (rec.input || 0) + (rec.cache_create || 0);
  const cacheRead = rec.cache_read || 0;
  const output = rec.output || 0;
  const thinking = rec.thinking || 0;
  const credit = rec.credit || 0;

  bucket.input += newInput;
  bucket.cacheCreate += rec.cache_create || 0;
  bucket.cacheRead += cacheRead;
  bucket.output += output;
  bucket.thinking += thinking;
  bucket.all += newInput + cacheRead + output;
  bucket.uncached += newInput + output;
  bucket.requests += 1;
  bucket.credit += credit;
}

function finalizeBucket(b) {
  const totalPrompt = b.input + b.cacheRead;
  return {
    input: b.input,
    cacheCreate: b.cacheCreate,
    cacheRead: b.cacheRead,
    output: b.output,
    thinking: b.thinking,
    all: b.all,
    uncached: b.uncached,
    requests: b.requests,
    credit: Math.round(b.credit * 100) / 100,
    cacheHitRate: totalPrompt > 0 ? b.cacheRead / totalPrompt : 0,
  };
}

/**
 * Aggregate all ledger rows into a self-contained frontend snapshot that supports
 * instant client-side switching between "All Agents" and any individual Agent,
 * plus date range filtering and single-day drill-down without re-querying SQLite.
 */
export function buildSnapshot({
  sessions,
  records,
  lastSyncAt,
  sourceStatuses = [],
  warnings = [],
  timeZone: requestedTz,
  maxSessions = 250,
}) {
  const timeZone = resolveTimeZone(requestedTz);
  const formatter = createDateFormatter(timeZone);
  const now = new Date();
  const today = formatLocalDate(now, formatter) || now.toISOString().slice(0, 10);

  const sessionMetaMap = new Map();
  let archivedSessionCount = 0;
  for (const s of sessions) {
    const key = `${s.agent}::${s.session_id}`;
    sessionMetaMap.set(key, s);
    if (s.active_in_source === 0) {
      archivedSessionCount += 1;
    }
  }

  const totals = createEmptyBucket();
  const dailyMap = new Map(); // date -> { bucket, sessionKeys: Set, byAgent: Map, models: Map }
  const agentMap = new Map(); // agent -> { bucket, sessionKeys: Set, activeDates: Set, todayBucket, models: Map }
  const sessionAggMap = new Map(); // agent::sessionId -> { meta, bucket, byDate: Map, models: Map, firstDate, lastDate, lastTs }

  for (const rec of records) {
    const agent = rec.agent;
    const sessionKey = `${agent}::${rec.session_id}`;
    const localDate = rec.timestamp_ms ? formatLocalDate(rec.timestamp_ms, formatter) : null;
    const dateKey = localDate || today;
    const model = rec.model || '未知模型';

    addRecordToBucket(totals, rec);

    // Agent bucket
    if (!agentMap.has(agent)) {
      agentMap.set(agent, {
        bucket: createEmptyBucket(),
        todayBucket: createEmptyBucket(),
        sessionKeys: new Set(),
        activeDates: new Set(),
        models: new Map(),
      });
    }
    const ag = agentMap.get(agent);
    addRecordToBucket(ag.bucket, rec);
    if (dateKey === today) {
      addRecordToBucket(ag.todayBucket, rec);
    }
    ag.sessionKeys.add(sessionKey);
    ag.activeDates.add(dateKey);
    if (!ag.models.has(model)) ag.models.set(model, createEmptyBucket());
    addRecordToBucket(ag.models.get(model), rec);

    // Daily bucket
    if (!dailyMap.has(dateKey)) {
      dailyMap.set(dateKey, {
        date: dateKey,
        bucket: createEmptyBucket(),
        sessionKeys: new Set(),
        byAgent: new Map(),
        models: new Map(), // key: `${agent}::${model}`
      });
    }
    const day = dailyMap.get(dateKey);
    addRecordToBucket(day.bucket, rec);
    day.sessionKeys.add(sessionKey);

    if (!day.byAgent.has(agent)) {
      day.byAgent.set(agent, {
        bucket: createEmptyBucket(),
        sessionKeys: new Set(),
        models: new Map(),
      });
    }
    const dayAg = day.byAgent.get(agent);
    addRecordToBucket(dayAg.bucket, rec);
    dayAg.sessionKeys.add(sessionKey);
    if (!dayAg.models.has(model)) dayAg.models.set(model, createEmptyBucket());
    addRecordToBucket(dayAg.models.get(model), rec);

    // Session bucket
    if (!sessionAggMap.has(sessionKey)) {
      const meta = sessionMetaMap.get(sessionKey);
      sessionAggMap.set(sessionKey, {
        agent,
        sessionId: rec.session_id,
        title: (meta && meta.title) || `会话 ${String(rec.session_id).slice(0, 8)}`,
        isSubagent: Boolean(meta && meta.is_subagent),
        parentSessionId: (meta && meta.parent_session_id) || '',
        isArchived: Boolean(meta && meta.active_in_source === 0),
        bucket: createEmptyBucket(),
        byDate: new Map(),
        models: new Map(),
        firstDate: dateKey,
        lastDate: dateKey,
        lastTs: rec.timestamp_ms || 0,
      });
    }
    const sa = sessionAggMap.get(sessionKey);
    addRecordToBucket(sa.bucket, rec);
    if (!sa.byDate.has(dateKey)) sa.byDate.set(dateKey, createEmptyBucket());
    addRecordToBucket(sa.byDate.get(dateKey), rec);
    if (!sa.models.has(model)) sa.models.set(model, createEmptyBucket());
    addRecordToBucket(sa.models.get(model), rec);
    if (dateKey < sa.firstDate) sa.firstDate = dateKey;
    if (dateKey > sa.lastDate) sa.lastDate = dateKey;
    if ((rec.timestamp_ms || 0) > sa.lastTs) sa.lastTs = rec.timestamp_ms || 0;
  }

  // Finalize daily series
  const daily = Array.from(dailyMap.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => {
      const byAgentObj = {};
      for (const [agId, agData] of entry.byAgent.entries()) {
        const modelsObj = {};
        for (const [m, mb] of agData.models.entries()) {
          modelsObj[m] = finalizeBucket(mb);
        }
        byAgentObj[agId] = {
          ...finalizeBucket(agData.bucket),
          sessions: agData.sessionKeys.size,
          models: modelsObj,
        };
      }
      return {
        date: entry.date,
        ...finalizeBucket(entry.bucket),
        sessions: entry.sessionKeys.size,
        byAgent: byAgentObj,
      };
    });

  // Finalize per-agent summaries (only active agents with data appear in primary list, ordered by usage desc)
  const agents = [];
  for (const cat of AGENT_CATALOG) {
    const ag = agentMap.get(cat.id);
    if (!ag || ag.bucket.requests === 0) continue;
    const sortedDates = Array.from(ag.activeDates).sort();
    agents.push({
      id: cat.id,
      name: cat.name,
      shortName: cat.shortName,
      color: cat.color,
      colorSoft: cat.colorSoft,
      hasCredit: cat.hasCredit,
      ...finalizeBucket(ag.bucket),
      today: finalizeBucket(ag.todayBucket),
      sessions: ag.sessionKeys.size,
      activeDays: sortedDates.length,
      streaks: computeStreaks(sortedDates, today),
    });
  }
  agents.sort((a, b) => b.all - a.all);

  // Finalize sessions list
  const sessionsList = Array.from(sessionAggMap.values())
    .map((sa) => {
      let primaryModel = '未知模型';
      let maxM = -1;
      for (const [m, mb] of sa.models.entries()) {
        if (mb.all > maxM) {
          maxM = mb.all;
          primaryModel = m;
        }
      }
      const byDateObj = {};
      for (const [d, db] of sa.byDate.entries()) {
        byDateObj[d] = finalizeBucket(db);
      }
      return {
        id: sa.sessionId,
        agent: sa.agent,
        agentName: AGENT_META_MAP[sa.agent]?.name || sa.agent,
        agentColor: AGENT_META_MAP[sa.agent]?.color || '#10b981',
        title: sa.title,
        isSubagent: sa.isSubagent,
        isArchived: sa.isArchived,
        primaryModel,
        firstDate: sa.firstDate,
        lastDate: sa.lastDate,
        lastTimestamp: sa.lastTs ? new Date(sa.lastTs).toISOString() : '',
        byDate: byDateObj,
        ...finalizeBucket(sa.bucket),
      };
    })
    .sort((a, b) => b.all - a.all);

  const streaks = computeStreaks(
    daily.map((d) => d.date),
    today
  );

  return {
    version: 1,
    generatedAt: now.toISOString(),
    lastSyncAt: lastSyncAt || now.toISOString(),
    timeZone,
    today,
    ledgerStats: {
      totalRecords: records.length,
      totalSessions: sessionsList.length,
      archivedSessions: archivedSessionCount,
    },
    warnings,
    sourceStatuses,
    totals: {
      ...finalizeBucket(totals),
      sessions: sessionsList.length,
      subagentSessions: sessionsList.filter((s) => s.isSubagent).length,
      activeDays: daily.length,
    },
    streaks,
    agents,
    daily,
    sessions: sessionsList.slice(0, maxSessions),
  };
}

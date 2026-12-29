import { formatCompact, formatCredit, renderShareCardPng } from './share-card.mjs';

const PREF_KEY = 'ai-agent-token-dashboard:prefs:v1';

const RANGE_LABELS = {
  all: '全部时间',
  '30d': '近 30 天',
  '7d': '近 7 天',
  today: '今日',
};

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREF_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREF_KEY,
      JSON.stringify({
        selectedAgent: state.selectedAgent,
        range: state.range,
        metric: state.metric,
        stackMode: state.stackMode,
        theme: state.theme,
        sessionFilter: state.sessionFilter,
        modelGroupMode: state.modelGroupMode,
      })
    );
  } catch {
    // ignore storage errors
  }
}

const savedPrefs = loadPrefs();

const state = {
  snapshot: null,
  selectedAgent: savedPrefs.selectedAgent || 'all',
  range: savedPrefs.range || 'all',
  metric: savedPrefs.metric || 'all',
  stackMode: savedPrefs.stackMode || 'token', // default: Token composition ('token' | 'agent')
  theme: savedPrefs.theme || 'dark',
  cardTheme: savedPrefs.theme || 'dark',
  selectedDate: null,
  sessionFilter: savedPrefs.sessionFilter || 'all',
  sessionSearch: '',
  showAllSessions: false,
  showAllModels: false,
  modelGroupMode: savedPrefs.modelGroupMode || 'by-agent', // 'by-agent' | 'merged'
  modelSortKey: 'metricValue',
  modelSortDir: 'desc',
  modelSearch: '',
  refreshing: false,
  sharePngDataUrl: '',
  shareSaving: false,
};

let lastRenderedHeatmap = { weeks: [], getHeatLevel: () => 0 };
let lastView = null;

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseUtcDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatUtcDate(d) {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function addDays(dateStr, delta) {
  const d = parseUtcDate(dateStr);
  d.setUTCDate(d.getUTCDate() + delta);
  return formatUtcDate(d);
}

function metricOf(bucket, metric) {
  if (!bucket) return 0;
  return metric === 'uncached' ? bucket.uncached || 0 : bucket.all || 0;
}

function getRangeStartDate(today, range) {
  if (range === 'today') return today;
  if (range === '7d') return addDays(today, -6);
  if (range === '30d') return addDays(today, -29);
  return null;
}

function applyTheme(theme) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', state.theme);
  const icon = $('tu-theme-icon');
  if (icon) {
    icon.innerHTML =
      state.theme === 'dark'
        ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
}

function extractDayForScope(dayEntry, agentId) {
  if (!dayEntry) return null;
  if (agentId === 'all') {
    return {
      date: dayEntry.date,
      input: dayEntry.input,
      cacheRead: dayEntry.cacheRead,
      output: dayEntry.output,
      thinking: dayEntry.thinking,
      all: dayEntry.all,
      uncached: dayEntry.uncached,
      requests: dayEntry.requests,
      sessions: dayEntry.sessions,
      credit: dayEntry.credit || 0,
      byAgent: dayEntry.byAgent || {},
    };
  }
  const sub = dayEntry.byAgent?.[agentId];
  if (!sub) return null;
  return {
    date: dayEntry.date,
    input: sub.input,
    cacheRead: sub.cacheRead,
    output: sub.output,
    thinking: sub.thinking,
    all: sub.all,
    uncached: sub.uncached,
    requests: sub.requests,
    sessions: sub.sessions,
    credit: sub.credit || 0,
    byAgent: { [agentId]: sub },
  };
}

function computeViewModel() {
  const snap = state.snapshot;
  if (!snap) return null;

  // Validate saved selectedAgent exists in current snapshot
  if (
    state.selectedAgent !== 'all' &&
    !snap.agents.some((a) => a.id === state.selectedAgent)
  ) {
    state.selectedAgent = 'all';
  }

  const metric = state.metric;
  const agentScope = state.selectedAgent;
  const startDate = getRangeStartDate(snap.today, state.range);

  // Scoped daily list (across all dates for heatmap, and filtered by range for charts/KPI)
  const allScopeDaily = [];
  const dailyByDate = new Map();
  for (const d of snap.daily) {
    const scoped = extractDayForScope(d, agentScope);
    if (!scoped || scoped.requests <= 0) continue;
    allScopeDaily.push(scoped);
    dailyByDate.set(scoped.date, scoped);
  }

  const rangeDaily = allScopeDaily.filter((d) => !startDate || d.date >= startDate);
  const kpiDaily = state.selectedDate
    ? dailyByDate.has(state.selectedDate)
      ? [dailyByDate.get(state.selectedDate)]
      : []
    : rangeDaily;

  let input = 0;
  let cacheRead = 0;
  let output = 0;
  let thinking = 0;
  let requests = 0;
  let credit = 0;

  // Model breakdown (keyed by agent::model when in 'all' so we show which agent ran it)
  const modelMap = new Map();
  const agentMetaById = new Map(snap.agents.map((a) => [a.id, a]));

  for (const d of kpiDaily) {
    input += d.input;
    cacheRead += d.cacheRead;
    output += d.output;
    thinking += d.thinking || 0;
    requests += d.requests;
    credit += d.credit || 0;

    for (const [agId, agDay] of Object.entries(d.byAgent || {})) {
      for (const [modelName, stats] of Object.entries(agDay.models || {})) {
        const key = agentScope === 'all' ? `${agId}::${modelName}` : modelName;
        if (!modelMap.has(key)) {
          const agMeta = agentMetaById.get(agId);
          modelMap.set(key, {
            model: modelName,
            agentId: agId,
            agentName: agMeta?.name || agId,
            agentColor: agMeta?.color || '#10b981',
            input: 0,
            cacheRead: 0,
            output: 0,
            thinking: 0,
            all: 0,
            uncached: 0,
            requests: 0,
            credit: 0,
          });
        }
        const acc = modelMap.get(key);
        acc.input += stats.input;
        acc.cacheRead += stats.cacheRead;
        acc.output += stats.output;
        acc.thinking += stats.thinking || 0;
        acc.all += stats.all;
        acc.uncached += stats.uncached;
        acc.requests += stats.requests;
        acc.credit += stats.credit || 0;
      }
    }
  }

  const allTokens = input + cacheRead + output;
  const uncachedTokens = input + output;
  const totalMetric = metric === 'uncached' ? uncachedTokens : allTokens;
  const cacheHitRate = input + cacheRead > 0 ? cacheRead / (input + cacheRead) : 0;

  // Peak day in active range
  let peakValue = 0;
  let peakDate = '';
  let peakTopAgent = '';
  for (const d of rangeDaily) {
    const v = metricOf(d, metric);
    if (v >= peakValue && v > 0) {
      peakValue = v;
      peakDate = d.date;
      if (agentScope === 'all') {
        let topName = '';
        let topV = -1;
        for (const [agId, agDay] of Object.entries(d.byAgent || {})) {
          const av = metricOf(agDay, metric);
          if (av > topV) {
            topV = av;
            topName = agentMetaById.get(agId)?.name || agId;
          }
        }
        peakTopAgent = topName;
      }
    }
  }

  const todayEntry = dailyByDate.get(snap.today);
  const todayMetric = metricOf(todayEntry, metric);
  const todayRequests = todayEntry ? todayEntry.requests : 0;
  const todayCredit = todayEntry ? todayEntry.credit || 0 : 0;
  const todayHitRate =
    todayEntry && todayEntry.input + todayEntry.cacheRead > 0
      ? todayEntry.cacheRead / (todayEntry.input + todayEntry.cacheRead)
      : 0;

  // Per-Agent breakdown cards (reactive to current range or selectedDate)
  const agentCards = snap.agents.map((ag) => {
    let aIn = 0;
    let aCache = 0;
    let aOut = 0;
    let aReq = 0;
    let aCredit = 0;
    let aSessions = 0;

    if (!state.selectedDate && state.range === 'all') {
      aIn = ag.input;
      aCache = ag.cacheRead;
      aOut = ag.output;
      aReq = ag.requests;
      aCredit = ag.credit || 0;
      aSessions = ag.sessions;
    } else {
      const relevantDays = state.selectedDate
        ? snap.daily.filter((d) => d.date === state.selectedDate)
        : snap.daily.filter((d) => !startDate || d.date >= startDate);
      for (const d of relevantDays) {
        const sub = d.byAgent?.[ag.id];
        if (!sub) continue;
        aIn += sub.input;
        aCache += sub.cacheRead;
        aOut += sub.output;
        aReq += sub.requests;
        aCredit += sub.credit || 0;
      }
      // Count matching sessions in this range
      for (const s of snap.sessions) {
        if (s.agent !== ag.id) continue;
        if (state.selectedDate) {
          if (s.byDate?.[state.selectedDate]) aSessions += 1;
        } else if (startDate) {
          if (Object.keys(s.byDate || {}).some((k) => k >= startDate)) aSessions += 1;
        }
      }
    }

    const aAll = aIn + aCache + aOut;
    const aUncached = aIn + aOut;
    const aMetric = metric === 'uncached' ? aUncached : aAll;
    const aTodayMetric = metricOf(ag.today, metric);
    const aHitRate = aIn + aCache > 0 ? aCache / (aIn + aCache) : 0;

    return {
      ...ag,
      scopedInput: aIn,
      scopedCacheRead: aCache,
      scopedOutput: aOut,
      scopedRequests: aReq,
      scopedSessions: aSessions,
      credit: Math.round(aCredit * 100) / 100,
      metricValue: aMetric,
      todayMetric: aTodayMetric,
      scopedHitRate: aHitRate,
    };
  });
  agentCards.sort((a, b) => b.metricValue - a.metricValue);

  const models = Array.from(modelMap.values())
    .map((m) => ({
      ...m,
      credit: Math.round((m.credit || 0) * 100) / 100,
      cacheHitRate: m.input + m.cacheRead > 0 ? m.cacheRead / (m.input + m.cacheRead) : 0,
      metricValue: metric === 'uncached' ? m.uncached : m.all,
    }))
    .sort((a, b) => b.metricValue - a.metricValue);

  // Scoped sessions
  const sessions = [];
  for (const s of snap.sessions || []) {
    if (agentScope !== 'all' && s.agent !== agentScope) continue;
    let sIn = 0;
    let sCache = 0;
    let sOut = 0;
    let sReq = 0;
    let sCredit = 0;

    if (state.selectedDate) {
      const b = s.byDate?.[state.selectedDate];
      if (!b) continue;
      sIn = b.input;
      sCache = b.cacheRead;
      sOut = b.output;
      sReq = b.requests;
      sCredit = b.credit || 0;
    } else if (startDate) {
      let matched = false;
      for (const [dKey, b] of Object.entries(s.byDate || {})) {
        if (dKey < startDate) continue;
        matched = true;
        sIn += b.input;
        sCache += b.cacheRead;
        sOut += b.output;
        sReq += b.requests;
        sCredit += b.credit || 0;
      }
      if (!matched) continue;
    } else {
      sIn = s.input;
      sCache = s.cacheRead;
      sOut = s.output;
      sReq = s.requests;
      sCredit = s.credit || 0;
    }

    const sAll = sIn + sCache + sOut;
    const sUncached = sIn + sOut;
    const sMetric = metric === 'uncached' ? sUncached : sAll;
    if (sMetric <= 0) continue;

    sessions.push({
      ...s,
      scopedInput: sIn,
      scopedCacheRead: sCache,
      scopedOutput: sOut,
      scopedRequests: sReq,
      scopedCredit: Math.round(sCredit * 100) / 100,
      scopedMetric: sMetric,
      scopedHitRate: sIn + sCache > 0 ? sCache / (sIn + sCache) : 0,
    });
  }
  sessions.sort((a, b) => b.scopedMetric - a.scopedMetric);

  const chartDays = buildChartDays(snap.today, rangeDaily, dailyByDate, startDate);

  const activeAgentObj =
    agentScope !== 'all' ? agentMetaById.get(agentScope) : null;
  const streaks = activeAgentObj ? activeAgentObj.streaks : snap.streaks;

  return {
    agentScope,
    activeAgentObj,
    selectedDate: state.selectedDate,
    input,
    cacheRead,
    output,
    thinking,
    allTokens,
    uncachedTokens,
    totalMetric,
    requests,
    credit: Math.round(credit * 100) / 100,
    activeDays: kpiDaily.length,
    sessionCount: sessions.length,
    cacheHitRate,
    peakValue,
    peakDate,
    peakTopAgent,
    todayMetric,
    todayRequests,
    todayCredit: Math.round(todayCredit * 100) / 100,
    todayHitRate,
    streaks,
    agentCards,
    models,
    sessions,
    chartDays,
    allScopeDaily,
    dailyByDate,
  };
}

function buildChartDays(today, rangeDaily, dailyByDate, startDate) {
  let first = startDate;
  if (!first) {
    if (rangeDaily.length > 0) {
      first = rangeDaily[0].date;
      const minFloor = addDays(today, -59);
      if (first < minFloor && rangeDaily.length > 45) {
        first = minFloor;
      }
    } else {
      first = addDays(today, -13);
    }
  }
  const list = [];
  let cursor = first;
  let guard = 0;
  while (cursor <= today && guard < 120) {
    const entry = dailyByDate.get(cursor);
    list.push(
      entry || {
        date: cursor,
        input: 0,
        cacheRead: 0,
        output: 0,
        thinking: 0,
        all: 0,
        uncached: 0,
        requests: 0,
        sessions: 0,
        credit: 0,
        byAgent: {},
      }
    );
    cursor = addDays(cursor, 1);
    guard += 1;
  }
  return list;
}

function buildHeatmapData(today, dailyByDate, metric) {
  const todayDate = parseUtcDate(today);
  const todayWeekday = (todayDate.getUTCDay() + 6) % 7;
  const endOfWeek = addDays(today, 6 - todayWeekday);
  const startOfGrid = addDays(endOfWeek, -(52 * 7 - 1));

  const weeks = [];
  const positiveValues = [];
  let cursor = startOfGrid;

  for (let w = 0; w < 52; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const future = cursor > today;
      const entry = dailyByDate.get(cursor);
      const val = entry ? metricOf(entry, metric) : 0;
      if (!future && val > 0) positiveValues.push(val);
      week.push({ date: cursor, future, value: val, entry: entry || null });
      cursor = addDays(cursor, 1);
    }
    weeks.push(week);
  }

  let logMin = 0;
  let logMax = 0;
  if (positiveValues.length > 0) {
    logMin = Math.log10(Math.min(...positiveValues) + 1);
    logMax = Math.log10(Math.max(...positiveValues) + 1);
  }

  function getHeatLevel(val) {
    if (!val || val <= 0) return 0;
    if (logMax <= logMin + 0.001) return 3;
    const ratio = (Math.log10(val + 1) - logMin) / (logMax - logMin);
    if (ratio <= 0.25) return 1;
    if (ratio <= 0.55) return 2;
    if (ratio <= 0.82) return 3;
    return 4;
  }

  return { weeks, getHeatLevel };
}

function showTooltip(event, html) {
  const tt = $('tu-tooltip');
  tt.innerHTML = html;
  tt.classList.add('is-visible');
  moveTooltip(event);
}

function moveTooltip(event) {
  const tt = $('tu-tooltip');
  if (!tt.classList.contains('is-visible')) return;
  const pad = 12;
  const rect = tt.getBoundingClientRect();
  let x = event.clientX + pad;
  let y = event.clientY + pad;
  if (x + rect.width > window.innerWidth - 8) x = event.clientX - rect.width - pad;
  if (y + rect.height > window.innerHeight - 8) y = event.clientY - rect.height - pad;
  tt.style.left = `${Math.max(8, x)}px`;
  tt.style.top = `${Math.max(8, y)}px`;
}

function hideTooltip() {
  $('tu-tooltip').classList.remove('is-visible');
}

function buildDayTooltipHtml(entry, snap, metric, agentScope) {
  if (!entry || entry.requests <= 0) {
    return `<div class="tu-tt-date">${entry?.date || ''}</div><div class="tu-tt-row"><span>消耗</span><strong>0 tokens</strong></div>`;
  }
  const hit =
    entry.input + entry.cacheRead > 0
      ? ((entry.cacheRead / (entry.input + entry.cacheRead)) * 100).toFixed(1)
      : '0.0';

  let agentRows = '';
  if (agentScope === 'all' && entry.byAgent) {
    const items = snap.agents
      .map((ag) => ({
        name: ag.name,
        color: ag.color,
        val: metricOf(entry.byAgent[ag.id], metric),
      }))
      .filter((x) => x.val > 0)
      .sort((a, b) => b.val - a.val);

    if (items.length > 0) {
      agentRows =
        '<div class="tu-tt-sep"></div>' +
        items
          .map(
            (x) =>
              `<div class="tu-tt-row"><span><span class="tu-dot" style="background:${x.color};margin-right:5px"></span>${escapeHtml(x.name)}</span><strong>${formatCompact(x.val)}</strong></div>`
          )
          .join('');
    }
  }

  return `
    <div class="tu-tt-date">${entry.date}</div>
    <div class="tu-tt-row"><span>${metric === 'uncached' ? '剔除缓存净增' : '含缓存总计'}</span><strong>${formatCompact(metricOf(entry, metric))}</strong></div>
    <div class="tu-tt-row"><span>新增输入</span><strong>${formatCompact(entry.input)}</strong></div>
    <div class="tu-tt-row"><span>缓存命中</span><strong>${formatCompact(entry.cacheRead)} (${hit}%)</strong></div>
    <div class="tu-tt-row"><span>输出${entry.thinking ? ` (思考 ${formatCompact(entry.thinking)})` : ''}</span><strong>${formatCompact(entry.output)}</strong></div>
    ${entry.credit > 0 ? `<div class="tu-tt-row"><span>实扣积分</span><strong>${formatCredit(entry.credit)}</strong></div>` : ''}
    <div class="tu-tt-row"><span>调用 / 会话</span><strong>${entry.requests} 次 / ${entry.sessions} 个</strong></div>
    ${agentRows}
  `;
}

function renderAgentNav(snap) {
  const nav = $('tu-agent-nav');
  const allMetric = metricOf(snap.totals, state.metric);
  const tabs = [
    {
      id: 'all',
      name: '全部汇总',
      color: 'var(--tu-accent)',
      val: allMetric,
    },
    ...snap.agents.map((a) => ({
      id: a.id,
      name: a.name,
      color: a.color,
      val: metricOf(a, state.metric),
    })),
  ];

  nav.innerHTML = tabs
    .map(
      (t) => `
      <button class="tu-agent-tab ${state.selectedAgent === t.id ? 'is-active' : ''}" type="button" data-agent-tab="${escapeHtml(t.id)}">
        <span class="tu-agent-dot" style="background:${t.color}"></span>
        <span>${escapeHtml(t.name)}</span>
        <span class="tu-tab-val">${formatCompact(t.val)}</span>
      </button>
    `
    )
    .join('');

  nav.querySelectorAll('[data-agent-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-agent-tab');
      if (next && next !== state.selectedAgent) {
        state.selectedAgent = next;
        state.showAllSessions = false;
        savePrefs();
        renderAll();
      }
    });
  });
}

function renderAgentBreakdown(view) {
  const breakdownSec = $('tu-agent-breakdown-section');
  const scopeBanner = $('tu-agent-scope-banner');

  if (view.agentScope !== 'all' && view.activeAgentObj) {
    breakdownSec.hidden = true;
    scopeBanner.hidden = false;
    $('tu-scope-dot').style.background = view.activeAgentObj.color;
    $('tu-scope-text').textContent = `当前正在查看「${view.activeAgentObj.name}」专属明细（下方图表、模型与会话均已联动筛选）`;
    return;
  }

  breakdownSec.hidden = false;
  scopeBanner.hidden = true;

  const grid = $('tu-agent-grid');
  const total = view.totalMetric || 1;
  grid.innerHTML = view.agentCards
    .map((ag) => {
      const sharePct = view.totalMetric > 0 ? ((ag.metricValue / total) * 100).toFixed(1) : '0.0';
      const barWidth = view.totalMetric > 0 ? Math.max(ag.metricValue > 0 ? 3 : 0, (ag.metricValue / total) * 100) : 0;
      const hitPct = (ag.scopedHitRate * 100).toFixed(1);
      return `
        <button class="tu-agent-card" type="button" data-agent-card="${escapeHtml(ag.id)}" title="点击进入 ${escapeHtml(ag.name)} 专属明细">
          <div class="tu-agent-card-head">
            <span class="tu-agent-card-name">
              <span class="tu-agent-dot" style="background:${ag.color}"></span>
              <span>${escapeHtml(ag.name)}</span>
            </span>
            <span class="tu-agent-share-pill" style="background:${ag.colorSoft};color:${ag.color}">${sharePct}%</span>
          </div>
          <div class="tu-agent-card-val-row">
            <span class="tu-agent-card-val">${formatCompact(ag.metricValue)}</span>
            <span class="tu-agent-card-today">今日 ${formatCompact(ag.todayMetric)}</span>
          </div>
          <div class="tu-agent-bar-track">
            <div class="tu-agent-bar-fill" style="width:${barWidth.toFixed(1)}%;background:${ag.color}"></div>
          </div>
          <div class="tu-agent-card-meta">
            <span>缓存 ${hitPct}% · ${ag.scopedSessions} 会话</span>
            ${
              ag.credit > 0
                ? `<span class="tu-agent-card-credit">实扣 ${formatCredit(ag.credit)} 积分</span>`
                : `<span>${ag.scopedRequests.toLocaleString('zh-CN')} 次调用</span>`
            }
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-agent-card]').forEach((card) => {
    card.addEventListener('click', () => {
      state.selectedAgent = card.getAttribute('data-agent-card');
      state.showAllSessions = false;
      savePrefs();
      renderAll();
    });
  });
}

function renderHeatmap(snap, view) {
  const { weeks, getHeatLevel } = buildHeatmapData(snap.today, view.dailyByDate, state.metric);
  lastRenderedHeatmap = { weeks, getHeatLevel };

  const titlePrefix = view.activeAgentObj ? `${view.activeAgentObj.name} ` : '全机';
  $('tu-heatmap-title').textContent = `${titlePrefix}每日活动热力图（52 周）`;

  const cell = 13;
  const gap = 3;
  const leftPad = 34;
  const topPad = 20;
  const width = leftPad + weeks.length * (cell + gap) + 6;
  const height = topPad + 7 * (cell + gap) + 4;

  const monthLabels = [];
  let lastMonth = '';
  weeks.forEach((week, col) => {
    const first = week.find((c) => !c.future);
    if (!first) return;
    const m = first.date.slice(0, 7);
    const dayNum = Number(first.date.slice(8, 10));
    if (m !== lastMonth && (col === 0 || dayNum <= 7)) {
      lastMonth = m;
      monthLabels.push({
        x: leftPad + col * (cell + gap),
        label: `${Number(m.slice(5, 7))}月`,
      });
    }
  });

  const weekdayLabels = [
    { row: 0, text: '周一' },
    { row: 2, text: '周三' },
    { row: 4, text: '周五' },
  ];

  const cellsSvg = [];
  weeks.forEach((week, col) => {
    const x = leftPad + col * (cell + gap);
    week.forEach((item, row) => {
      if (item.future) return;
      const y = topPad + row * (cell + gap);
      const level = getHeatLevel(item.value);
      const selected = state.selectedDate === item.date;
      const cls = [
        'tu-heat-cell',
        item.value > 0 ? 'has-data' : '',
        selected ? 'is-selected' : '',
      ]
        .filter(Boolean)
        .join(' ');
      cellsSvg.push(
        `<rect class="${cls}" data-date="${item.date}" x="${x}" y="${y}" width="${cell}" height="${cell}" fill="var(--tu-heat-${level})" />`
      );
    });
  });

  const container = $('tu-heatmap-scroll');
  container.innerHTML = `
    <svg class="tu-heatmap-svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="52 周每日 Token 活动热力图">
      ${monthLabels
        .map(
          (m) =>
            `<text x="${m.x}" y="12" font-size="10.5" fill="var(--tu-text-subtle)">${m.label}</text>`
        )
        .join('')}
      ${weekdayLabels
        .map(
          (w) =>
            `<text x="0" y="${topPad + w.row * (cell + gap) + cell - 2}" font-size="10" fill="var(--tu-text-subtle)">${w.text}</text>`
        )
        .join('')}
      ${cellsSvg.join('')}
    </svg>
  `;

  requestAnimationFrame(() => {
    container.scrollLeft = container.scrollWidth;
  });

  container.querySelectorAll('.tu-heat-cell').forEach((el) => {
    const date = el.getAttribute('data-date');
    const entry = view.dailyByDate.get(date) || { date, requests: 0 };
    el.addEventListener('mouseenter', (ev) => {
      showTooltip(ev, buildDayTooltipHtml(entry, snap, state.metric, view.agentScope));
    });
    el.addEventListener('mousemove', moveTooltip);
    el.addEventListener('mouseleave', hideTooltip);
    el.addEventListener('click', () => {
      if (!entry || entry.requests <= 0) return;
      state.selectedDate = state.selectedDate === date ? null : date;
      renderAll();
    });
  });
}

function renderBarChart(snap, view) {
  const stackWrap = $('tu-stack-mode-wrap');
  const effectiveStack = view.agentScope === 'all' ? state.stackMode : 'token';
  stackWrap.hidden = view.agentScope !== 'all';

  document.querySelectorAll('[data-stack]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-stack') === state.stackMode);
  });

  // Render legend
  const legendEl = $('tu-bar-legend');
  if (effectiveStack === 'agent') {
    legendEl.innerHTML = snap.agents
      .map(
        (ag) =>
          `<span class="tu-bar-legend-item"><span class="tu-dot" style="background:${ag.color}"></span>${escapeHtml(ag.name)}</span>`
      )
      .join('');
  } else {
    const items =
      state.metric === 'uncached'
        ? [
            { label: '新增输入', color: 'var(--tu-input)' },
            { label: '模型输出', color: 'var(--tu-output)' },
          ]
        : [
            { label: '缓存命中', color: 'var(--tu-cache)' },
            { label: '新增输入', color: 'var(--tu-input)' },
            { label: '模型输出', color: 'var(--tu-output)' },
          ];
    legendEl.innerHTML = items
      .map(
        (it) =>
          `<span class="tu-bar-legend-item"><span class="tu-dot" style="background:${it.color}"></span>${it.label}</span>`
      )
      .join('');
  }

  const wrap = $('tu-bar-chart');
  const days = view.chartDays;
  if (!days || days.length === 0) {
    wrap.innerHTML = '<div class="tu-empty">当前区间暂无 Token 记录</div>';
    return;
  }

  const metric = state.metric;
  const maxVal = Math.max(1, ...days.map((d) => metricOf(d, metric)));

  const leftPad = 56;
  const rightPad = 16;
  const topPad = 14;
  const bottomPad = 28;
  const plotH = 266;
  const totalH = topPad + plotH + bottomPad;

  const minBarSlot = days.length > 35 ? 10 : 20;
  const rectW = Math.floor(wrap.getBoundingClientRect().width || wrap.clientWidth || 580);
  const containerW = Math.max(rectW, 380);
  const svgW = Math.max(containerW, leftPad + rightPad + days.length * minBarSlot);
  const plotW = svgW - leftPad - rightPad;
  const slotW = plotW / days.length;
  const barW = Math.max(5, Math.min(26, slotW * 0.66));

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const gridSvg = ticks
    .map((ratio) => {
      const y = topPad + plotH - ratio * plotH;
      const val = maxVal * ratio;
      return `
        <line x1="${leftPad}" y1="${y}" x2="${svgW - rightPad}" y2="${y}" stroke="var(--tu-border)" stroke-dasharray="${ratio === 0 ? '' : '3 3'}" />
        <text x="${leftPad - 7}" y="${y + 3.5}" text-anchor="end" font-size="10" fill="var(--tu-text-subtle)">${ratio === 0 ? '0' : formatCompact(val)}</text>
      `;
    })
    .join('');

  const labelStep = Math.max(1, Math.ceil(days.length / 8));
  const barsSvg = days
    .map((d, idx) => {
      const xCenter = leftPad + idx * slotW + slotW / 2;
      const xBar = xCenter - barW / 2;
      const isSelected = state.selectedDate === d.date;

      let segs;
      if (effectiveStack === 'agent') {
        segs = snap.agents.map((ag) => ({
          val: metricOf(d.byAgent?.[ag.id], metric),
          color: ag.color,
        }));
      } else if (metric === 'uncached') {
        segs = [
          { val: d.input, color: 'var(--tu-input)' },
          { val: d.output, color: 'var(--tu-output)' },
        ];
      } else {
        segs = [
          { val: d.cacheRead, color: 'var(--tu-cache)' },
          { val: d.input, color: 'var(--tu-input)' },
          { val: d.output, color: 'var(--tu-output)' },
        ];
      }

      let yCursor = topPad + plotH;
      const rectParts = [];
      for (const seg of segs) {
        if (seg.val <= 0) continue;
        const h = Math.max(1.5, (seg.val / maxVal) * plotH);
        yCursor -= h;
        rectParts.push(
          `<rect x="${xBar}" y="${Math.max(topPad, yCursor)}" width="${barW}" height="${h}" rx="1.5" fill="${seg.color}" />`
        );
      }

      const isLast = idx === days.length - 1;
      const minGapFromLast = Math.max(3, Math.ceil(labelStep * 0.6));
      const showLabel = isLast || (idx % labelStep === 0 && days.length - 1 - idx >= minGapFromLast);
      const shortDate = d.date.slice(5);
      return `
        <g class="tu-bar-group ${isSelected ? 'is-selected' : ''}" data-date="${d.date}">
          <rect class="tu-bar-hit" x="${leftPad + idx * slotW}" y="${topPad}" width="${slotW}" height="${plotH}" fill="transparent" rx="4" />
          ${rectParts.join('')}
          ${
            showLabel
              ? `<text x="${xCenter}" y="${topPad + plotH + 17}" text-anchor="middle" font-size="10" fill="${isSelected ? 'var(--tu-text)' : 'var(--tu-text-subtle)'}" font-weight="${isSelected ? '600' : '400'}">${shortDate}</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  wrap.innerHTML = `
    <svg width="${svgW}" height="${totalH}" viewBox="0 0 ${svgW} ${totalH}" role="img" aria-label="每日 Token 柱状趋势图">
      ${gridSvg}
      ${barsSvg}
    </svg>
  `;

  requestAnimationFrame(() => {
    wrap.scrollLeft = wrap.scrollWidth;
  });

  const dayMap = new Map(days.map((d) => [d.date, d]));
  wrap.querySelectorAll('.tu-bar-group').forEach((el) => {
    const date = el.getAttribute('data-date');
    const d = dayMap.get(date);
    el.addEventListener('mouseenter', (ev) => {
      showTooltip(ev, buildDayTooltipHtml(d, snap, state.metric, view.agentScope));
    });
    el.addEventListener('mousemove', moveTooltip);
    el.addEventListener('mouseleave', hideTooltip);
    el.addEventListener('click', () => {
      if (!d || d.requests <= 0) return;
      state.selectedDate = state.selectedDate === date ? null : date;
      renderAll();
    });
  });
}

function renderModels(view) {
  $('tu-cache-hit-pill').textContent = `缓存命中 ${(view.cacheHitRate * 100).toFixed(1)}%`;

  const list = $('tu-model-list');
  if (!view.models.length) {
    list.innerHTML = '<div class="tu-empty">当前区间暂无模型调用记录</div>';
    return;
  }

  const maxVal = view.models[0]?.metricValue || 1;
  const visibleModels = state.showAllModels ? view.models : view.models.slice(0, 5);
  const itemsHtml = visibleModels
    .map((m) => {
      const pct = view.totalMetric > 0 ? ((m.metricValue / view.totalMetric) * 100).toFixed(1) : '0.0';
      const rel = (m.metricValue / maxVal) * 100;
      const denom = m.metricValue || 1;
      const wCache = state.metric === 'uncached' ? 0 : (m.cacheRead / denom) * rel;
      const wInput = (m.input / denom) * rel;
      const wOutput = (m.output / denom) * rel;
      const hit = m.input + m.cacheRead > 0 ? ((m.cacheRead / (m.input + m.cacheRead)) * 100).toFixed(0) : '0';

      const agentBadge =
        view.agentScope === 'all'
          ? `<span class="tu-tag tu-tag-agent" style="background:${m.agentColor}22;color:${m.agentColor}">${escapeHtml(m.agentName)}</span>`
          : '';

      return `
        <div class="tu-model-item">
          <div class="tu-model-top">
            <div class="tu-model-left">
              ${agentBadge}
              <span class="tu-model-name" title="${escapeHtml(m.model)}">${escapeHtml(m.model)}</span>
            </div>
            <span class="tu-model-val">${formatCompact(m.metricValue)} <span style="color:var(--tu-text-muted);font-weight:400">(${pct}%)</span></span>
          </div>
          <div class="tu-progress-track">
            ${wCache > 0 ? `<div class="tu-progress-seg" style="width:${wCache.toFixed(2)}%;background:var(--tu-cache)"></div>` : ''}
            ${wInput > 0 ? `<div class="tu-progress-seg" style="width:${wInput.toFixed(2)}%;background:var(--tu-input)"></div>` : ''}
            ${wOutput > 0 ? `<div class="tu-progress-seg" style="width:${wOutput.toFixed(2)}%;background:var(--tu-output)"></div>` : ''}
          </div>
          <div class="tu-model-sub">
            <span>输入 ${formatCompact(m.input)} · 缓存 ${formatCompact(m.cacheRead)} (${hit}%) · 输出 ${formatCompact(m.output)}${m.thinking ? ` (思考 ${formatCompact(m.thinking)})` : ''}</span>
            <span>${m.credit > 0 ? `<span class="tu-td-credit">实扣 ${formatCredit(m.credit)} 积分</span> · ` : ''}${m.requests.toLocaleString('zh-CN')} 次</span>
          </div>
        </div>
      `;
    })
    .join('');

  const toggleBtnHtml =
    view.models.length > 5
      ? `<div class="tu-more-wrap"><button class="tu-btn" id="tu-toggle-models-btn" type="button">${
          state.showAllModels ? '收起模型列表' : `展开全部 ${view.models.length} 个模型`
        }</button></div>`
      : '';

  list.innerHTML = itemsHtml + toggleBtnHtml;
  const toggleBtn = $('tu-toggle-models-btn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      state.showAllModels = !state.showAllModels;
      renderModels(view);
    });
  }
}

function getModelTableRows(view) {
  const effectiveGroup = view.agentScope === 'all' ? state.modelGroupMode : 'by-agent';
  let rows;

  if (effectiveGroup === 'merged') {
    const merged = new Map();
    for (const m of view.models) {
      if (!merged.has(m.model)) {
        merged.set(m.model, {
          model: m.model,
          agents: [],
          agentColor: m.agentColor,
          input: 0,
          cacheRead: 0,
          output: 0,
          thinking: 0,
          all: 0,
          uncached: 0,
          requests: 0,
          credit: 0,
        });
      }
      const acc = merged.get(m.model);
      if (!acc.agents.some((a) => a.id === m.agentId)) {
        acc.agents.push({ id: m.agentId, name: m.agentName, color: m.agentColor });
      }
      acc.input += m.input;
      acc.cacheRead += m.cacheRead;
      acc.output += m.output;
      acc.thinking += m.thinking || 0;
      acc.all += m.all;
      acc.uncached += m.uncached;
      acc.requests += m.requests;
      acc.credit += m.credit || 0;
    }
    rows = Array.from(merged.values()).map((r) => ({
      ...r,
      credit: Math.round(r.credit * 100) / 100,
      cacheHitRate: r.input + r.cacheRead > 0 ? r.cacheRead / (r.input + r.cacheRead) : 0,
      metricValue: state.metric === 'uncached' ? r.uncached : r.all,
      agentSearchText: r.agents.map((a) => a.name).join(' '),
    }));
  } else {
    rows = view.models.map((m) => ({
      ...m,
      agents: [{ id: m.agentId, name: m.agentName, color: m.agentColor }],
      agentSearchText: m.agentName,
    }));
  }

  const query = state.modelSearch.trim().toLowerCase();
  if (query) {
    rows = rows.filter((r) => `${r.model} ${r.agentSearchText}`.toLowerCase().includes(query));
  }

  const dir = state.modelSortDir === 'asc' ? 1 : -1;
  const key = state.modelSortKey;
  rows.sort((a, b) => {
    if (key === 'model') return a.model.localeCompare(b.model, 'zh-CN') * dir;
    const va = a[key] ?? 0;
    const vb = b[key] ?? 0;
    if (va === vb) return b.metricValue - a.metricValue;
    return (va - vb) * dir;
  });

  return rows;
}

function renderModelTable(view) {
  const groupWrap = $('tu-model-group-wrap');
  groupWrap.hidden = view.agentScope !== 'all';
  document.querySelectorAll('[data-model-group]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-model-group') === state.modelGroupMode);
  });

  const rows = getModelTableRows(view);
  const totalCredit = Math.round(rows.reduce((s, r) => s + (r.credit || 0), 0) * 100) / 100;
  const totalReq = rows.reduce((s, r) => s + r.requests, 0);
  $('tu-model-table-meta').textContent = `共 ${rows.length} 项模型记录 · 合计 ${totalReq.toLocaleString('zh-CN')} 次调用${
    totalCredit > 0 ? ` · 实扣 ${formatCredit(totalCredit)} 积分` : ''
  }`;

  const wrap = $('tu-model-table-wrap');
  if (!rows.length) {
    wrap.innerHTML = '<div class="tu-empty">当前筛选条件下暂无模型消耗记录</div>';
    return;
  }

  const maxMetric = Math.max(1, ...rows.map((r) => r.metricValue));
  const totalMetricDenom = rows.reduce((s, r) => s + r.metricValue, 0) || 1;
  const totalIn = rows.reduce((s, r) => s + r.input, 0);
  const totalCache = rows.reduce((s, r) => s + r.cacheRead, 0);
  const totalOut = rows.reduce((s, r) => s + r.output, 0);
  const totalThink = rows.reduce((s, r) => s + (r.thinking || 0), 0);
  const totalHit = totalIn + totalCache > 0 ? (totalCache / (totalIn + totalCache)) * 100 : 0;

  const cols = [
    { key: 'rank', label: '#', left: true, sortable: false },
    { key: 'model', label: '模型 / 来源', left: true, sortable: true },
    {
      key: 'metricValue',
      label: state.metric === 'uncached' ? '净增消耗' : '总消耗',
      sortable: true,
    },
    { key: 'input', label: '新增输入', sortable: true },
    { key: 'cacheRead', label: '缓存命中', sortable: true },
    { key: 'output', label: '模型输出', sortable: true },
    { key: 'requests', label: '调用次数', sortable: true },
    { key: 'credit', label: '实扣积分', sortable: true },
  ];

  const thHtml = cols
    .map((c) => {
      const sorted = c.sortable && state.modelSortKey === c.key;
      const arrow = sorted ? (state.modelSortDir === 'asc' ? '▲' : '▼') : '';
      const cls = [
        c.left ? 'is-left' : '',
        c.sortable ? 'is-sortable' : '',
        sorted ? 'is-sorted' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return `<th class="${cls}" ${c.sortable ? `data-model-sort="${c.key}"` : ''}>${c.label}${
        arrow ? `<span class="tu-sort-arrow">${arrow}</span>` : ''
      }</th>`;
    })
    .join('');

  const tbodyHtml = rows
    .map((r, idx) => {
      const sharePct = ((r.metricValue / totalMetricDenom) * 100).toFixed(1);
      const barPct = Math.max(3, (r.metricValue / maxMetric) * 100);
      const hitPct = (r.cacheHitRate * 100).toFixed(1);
      const badges = r.agents
        .map(
          (a) =>
            `<span class="tu-tag tu-tag-agent" style="background:${a.color}22;color:${a.color}">${escapeHtml(a.name)}</span>`
        )
        .join('');
      const barColor = r.agents[0]?.color || 'var(--tu-accent)';
      return `
        <tr>
          <td class="is-left tu-rank" style="text-align:left">${idx + 1}</td>
          <td class="is-left">
            <div class="tu-td-model">
              ${badges}
              <span class="tu-td-model-name" title="${escapeHtml(r.model)}">${escapeHtml(r.model)}</span>
            </div>
          </td>
          <td>
            <div class="tu-td-total-wrap">
              <span class="tu-td-total-val">${formatCompact(r.metricValue)}<span class="tu-td-sub">(${sharePct}%)</span></span>
              <div class="tu-td-bar"><div class="tu-td-bar-fill" style="width:${barPct.toFixed(1)}%;background:${barColor}"></div></div>
            </div>
          </td>
          <td>${formatCompact(r.input)}</td>
          <td>${formatCompact(r.cacheRead)}<span class="tu-td-sub">(${hitPct}%)</span></td>
          <td>${formatCompact(r.output)}${r.thinking ? `<span class="tu-td-sub">(思 ${formatCompact(r.thinking)})</span>` : ''}</td>
          <td>${r.requests.toLocaleString('zh-CN')}</td>
          <td>${r.credit > 0 ? `<span class="tu-td-credit">${formatCredit(r.credit)}</span>` : '<span class="tu-td-muted">—</span>'}</td>
        </tr>
      `;
    })
    .join('');

  const tfootHtml = `
    <tfoot>
      <tr>
        <td class="is-left"></td>
        <td class="is-left">合计（${rows.length} 项）</td>
        <td>${formatCompact(rows.reduce((s, r) => s + r.metricValue, 0))}</td>
        <td>${formatCompact(totalIn)}</td>
        <td>${formatCompact(totalCache)}<span class="tu-td-sub">(${totalHit.toFixed(1)}%)</span></td>
        <td>${formatCompact(totalOut)}${totalThink ? `<span class="tu-td-sub">(思 ${formatCompact(totalThink)})</span>` : ''}</td>
        <td>${totalReq.toLocaleString('zh-CN')}</td>
        <td>${totalCredit > 0 ? `<span class="tu-td-credit">${formatCredit(totalCredit)}</span>` : '<span class="tu-td-muted">—</span>'}</td>
      </tr>
    </tfoot>
  `;

  wrap.innerHTML = `
    <table class="tu-table">
      <thead><tr>${thHtml}</tr></thead>
      <tbody>${tbodyHtml}</tbody>
      ${tfootHtml}
    </table>
  `;

  wrap.querySelectorAll('[data-model-sort]').forEach((th) => {
    th.addEventListener('click', () => {
      const k = th.getAttribute('data-model-sort');
      if (state.modelSortKey === k) {
        state.modelSortDir = state.modelSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        state.modelSortKey = k;
        state.modelSortDir = k === 'model' ? 'asc' : 'desc';
      }
      renderModelTable(view);
    });
  });
}

function exportModelsCsv() {
  if (!lastView || !state.snapshot) return;
  const rows = getModelTableRows(lastView);
  const esc = (v) => {
    const s = String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const headers = [
    '模型名称',
    '来源Agent',
    '含缓存总Token',
    '剔除缓存净增',
    '新增输入',
    '缓存命中',
    '缓存命中率(%)',
    '模型输出',
    '思考Token',
    '调用次数',
    '实扣积分',
  ];
  const lines = [
    headers,
    ...rows.map((r) => [
      r.model,
      r.agents.map((a) => a.name).join(' / '),
      r.all,
      r.uncached,
      r.input,
      r.cacheRead,
      (r.cacheHitRate * 100).toFixed(1),
      r.output,
      r.thinking || 0,
      r.requests,
      r.credit || 0,
    ]),
  ];
  const csv = '\uFEFF' + lines.map((line) => line.map(esc).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `model-usage-${state.selectedAgent}-${state.selectedDate || state.range}-${state.snapshot.today}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderSessions(view) {
  const query = state.sessionSearch.trim().toLowerCase();
  const filtered = view.sessions.filter((s) => {
    if (state.sessionFilter === 'main' && s.isSubagent) return false;
    if (state.sessionFilter === 'subagent' && !s.isSubagent) return false;
    if (query) {
      const hay = `${s.title} ${s.primaryModel} ${s.agentName} ${s.id}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  const archivedInFiltered = filtered.filter((s) => s.isArchived).length;
  $('tu-session-count').textContent = `共 ${filtered.length} 个会话${
    archivedInFiltered > 0 ? `（含 ${archivedInFiltered} 个已归档保护）` : ''
  }`;

  const listEl = $('tu-session-list');
  if (!filtered.length) {
    listEl.innerHTML = '<div class="tu-empty">没有符合筛选条件的会话</div>';
    $('tu-session-more-wrap').innerHTML = '';
    return;
  }

  const limit = state.showAllSessions ? filtered.length : 15;
  const shown = filtered.slice(0, limit);
  const maxVal = filtered[0]?.scopedMetric || 1;

  listEl.innerHTML = shown
    .map((s, idx) => {
      const pct = Math.max(2, (s.scopedMetric / maxVal) * 100);
      const hitPct = (s.scopedHitRate * 100).toFixed(0);
      const dateStr = state.selectedDate || s.lastDate;
      return `
        <div class="tu-session-row">
          <div class="tu-rank">#${idx + 1}</div>
          <div class="tu-session-main">
            <div class="tu-session-title-line">
              <span class="tu-tag tu-tag-agent" style="background:${s.agentColor}22;color:${s.agentColor}">${escapeHtml(s.agentName)}</span>
              <span class="tu-session-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</span>
              ${s.isSubagent ? '<span class="tu-tag tu-tag-sub">子Agent</span>' : ''}
              ${s.isArchived ? '<span class="tu-tag tu-tag-archived" title="原客户端已删除该对话，历史用量已由本地防删账本永久保留">已归档</span>' : ''}
              <span class="tu-tag tu-tag-model">${escapeHtml(s.primaryModel)}</span>
            </div>
            <div class="tu-session-meta">
              <span>${dateStr}</span>
              <span>输入 ${formatCompact(s.scopedInput)} · 缓存 ${formatCompact(s.scopedCacheRead)} (${hitPct}%) · 输出 ${formatCompact(s.scopedOutput)}</span>
              <span>${s.scopedRequests} 次</span>
              ${s.scopedCredit > 0 ? `<span style="color:var(--tu-cache)">实扣 ${formatCredit(s.scopedCredit)} 积分</span>` : ''}
            </div>
          </div>
          <div class="tu-session-right">
            <div class="tu-session-tokens">${formatCompact(s.scopedMetric)}</div>
            <div class="tu-mini-bar"><div class="tu-mini-fill" style="width:${pct.toFixed(1)}%;background:${s.agentColor}"></div></div>
          </div>
        </div>
      `;
    })
    .join('');

  const moreWrap = $('tu-session-more-wrap');
  if (filtered.length > 15) {
    moreWrap.innerHTML = `<button class="tu-btn" id="tu-toggle-more-btn" type="button">${
      state.showAllSessions ? '收起列表' : `展开全部 ${filtered.length} 个会话`
    }</button>`;
    $('tu-toggle-more-btn').addEventListener('click', () => {
      state.showAllSessions = !state.showAllSessions;
      renderSessions(view);
    });
  } else {
    moreWrap.innerHTML = '';
  }
}

function renderStatusFooter(snap) {
  const syncTime = snap.lastSyncAt
    ? new Date(snap.lastSyncAt).toLocaleString('zh-CN', { hour12: false })
    : '-';
  const ls = snap.ledgerStats || { totalRecords: 0, totalSessions: 0, archivedSessions: 0 };
  $('tu-ledger-meta').textContent = `最近同步 ${syncTime} · 防删账本已保护 ${ls.totalRecords.toLocaleString(
    'zh-CN'
  )} 条调用 / ${ls.totalSessions} 个会话${
    ls.archivedSessions > 0 ? `（含 ${ls.archivedSessions} 个已删归档）` : ''
  }`;

  const pills = $('tu-source-pills');
  pills.innerHTML = (snap.sourceStatuses || [])
    .map(
      (st) => `
      <span class="tu-source-pill">
        <span class="tu-st-dot tu-st-${escapeHtml(st.kind)}"></span>
        <strong>${escapeHtml(st.name)}</strong>
        <span>${escapeHtml(st.detail)}</span>
      </span>
    `
    )
    .join('');
}

function renderAll() {
  const snap = state.snapshot;
  if (!snap) return;

  const view = computeViewModel();
  if (!view) return;
  lastView = view;

  // Subtitle & brand dot color
  const firstDay = snap.daily[0]?.date || snap.today;
  $('tu-brand-dot').style.background = view.activeAgentObj?.color || 'var(--tu-accent)';
  $('tu-subtitle').textContent = `${snap.timeZone} · ${firstDay} 至 ${snap.today} · 已纳管 ${snap.agents.length} 个活跃 Agent（共 ${snap.totals.sessions} 会话）`;

  // Warnings
  const warnBox = $('tu-warnings');
  if (snap.warnings && snap.warnings.length > 0) {
    warnBox.hidden = false;
    warnBox.textContent = `提示：${snap.warnings.join('；')}`;
  } else {
    warnBox.hidden = true;
  }

  // Segmented controls active states
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-range') === state.range);
  });
  document.querySelectorAll('[data-metric]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-metric') === state.metric);
  });
  document.querySelectorAll('[data-session-filter]').forEach((btn) => {
    btn.classList.toggle(
      'is-active',
      btn.getAttribute('data-session-filter') === state.sessionFilter
    );
  });

  renderAgentNav(snap);

  // Layer 1: KPIs
  const rangeShort = state.range === 'all' ? '累计' : RANGE_LABELS[state.range] || '累计';
  const scopePrefix = view.activeAgentObj ? `${view.activeAgentObj.name} ` : '全机';
  $('tu-kpi-total-label').textContent = state.selectedDate
    ? `${scopePrefix} · ${state.selectedDate}`
    : `${scopePrefix}${rangeShort}消耗`;
  $('tu-kpi-total-val').textContent = formatCompact(view.totalMetric);
  $('tu-kpi-total-sub').textContent =
    state.metric === 'uncached'
      ? `新增输入 ${formatCompact(view.input)} · 输出 ${formatCompact(view.output)}${view.thinking ? ` (思考 ${formatCompact(view.thinking)})` : ''}`
      : `输入 ${formatCompact(view.input)} · 缓存 ${formatCompact(view.cacheRead)} · 输出 ${formatCompact(view.output)}`;

  const creditPill = $('tu-kpi-credit-pill');
  if (view.credit > 0) {
    creditPill.hidden = false;
    creditPill.title = 'WorkBuddy 官方实扣积分';
    creditPill.textContent = `实扣 ${formatCredit(view.credit)} 积分`;
  } else {
    creditPill.hidden = true;
  }

  $('tu-kpi-today-val').textContent = formatCompact(view.todayMetric);
  $('tu-kpi-today-sub').textContent = `${view.todayRequests} 次调用 · 缓存命中 ${(view.todayHitRate * 100).toFixed(1)}%${
    view.todayCredit > 0 ? ` · ${formatCredit(view.todayCredit)} 积分` : ''
  }`;

  $('tu-kpi-peak-val').textContent = formatCompact(view.peakValue);
  $('tu-kpi-peak-sub').textContent = view.peakDate
    ? `${view.peakDate}${view.peakTopAgent ? ` · 主力 ${view.peakTopAgent}` : ''}（点击下钻）`
    : '区间内暂无记录';
  const peakCard = $('tu-kpi-peak-card');
  peakCard.classList.toggle('is-clickable', Boolean(view.peakDate));
  peakCard.dataset.peakDate = view.peakDate || '';

  $('tu-kpi-streak-val').textContent = `${view.streaks.current} 天`;
  $('tu-kpi-streak-sub').textContent = `历史最长 ${view.streaks.best} 天 · 累计活跃 ${view.streaks.activeDays} 天`;

  // Layer 2: Agent breakdown
  renderAgentBreakdown(view);

  // Selected date chip
  const chipSlot = $('tu-selected-date-slot');
  if (state.selectedDate) {
    chipSlot.innerHTML = `<span class="tu-chip">已选日期：${state.selectedDate}<button class="tu-chip-clear" id="tu-clear-date-btn" type="button" title="清除单日筛选">×</button></span>`;
    $('tu-clear-date-btn').addEventListener('click', () => {
      state.selectedDate = null;
      renderAll();
    });
  } else {
    chipSlot.innerHTML = '';
  }

  $('tu-heatmap-summary').textContent = `过去 52 周累计活跃 ${view.streaks.activeDays} 天，点击任意有数据格子可单日下钻`;

  renderHeatmap(snap, view);
  renderBarChart(snap, view);
  renderModels(view);
  renderModelTable(view);
  renderSessions(view);
  renderStatusFooter(snap);
}

async function fetchSnapshot(forceRefresh = false) {
  if (state.refreshing) return;
  state.refreshing = true;
  const refreshBtn = $('tu-refresh-btn');
  const refreshIcon = $('tu-refresh-icon');
  if (refreshBtn) refreshBtn.disabled = true;
  if (refreshIcon) refreshIcon.classList.add('tu-spin');

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const qs = new URLSearchParams();
    if (forceRefresh) qs.set('refresh', '1');
    if (tz) qs.set('tz', tz);
    const res = await fetch(`/api/snapshot?${qs.toString()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.snapshot = await res.json();
    $('tu-loading').hidden = true;
    $('tu-main').hidden = false;
    renderAll();
  } catch (err) {
    $('tu-loading').hidden = false;
    $('tu-loading').innerHTML = `<div class="tu-empty">加载用量数据失败：${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
  } finally {
    state.refreshing = false;
    if (refreshBtn) refreshBtn.disabled = false;
    if (refreshIcon) refreshIcon.classList.remove('tu-spin');
  }
}

function updateShareCardPreview() {
  if (!state.snapshot || !lastView) return;
  const rangeLabel = state.selectedDate || RANGE_LABELS[state.range] || '全部时间';
  const dataUrl = renderShareCardPng({
    snapshot: state.snapshot,
    view: lastView,
    selectedAgent: state.selectedAgent,
    rangeLabel,
    metric: state.metric,
    cardTheme: state.cardTheme,
    heatmapWeeks: lastRenderedHeatmap.weeks,
    getHeatLevel: lastRenderedHeatmap.getHeatLevel,
  });
  state.sharePngDataUrl = dataUrl;
  $('tu-share-img').src = dataUrl;
  document.querySelectorAll('[data-card-theme]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-card-theme') === state.cardTheme);
  });
}

function openShareModal() {
  if (!state.snapshot || !lastView) return;
  state.cardTheme = state.theme;
  $('tu-share-status').textContent = '';
  $('tu-share-status').className = 'tu-modal-status';
  updateShareCardPreview();
  $('tu-share-modal').hidden = false;
}

function closeShareModal() {
  $('tu-share-modal').hidden = true;
}

function triggerExport(format) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  const qs = new URLSearchParams({
    format,
    agent: state.selectedAgent,
    tz,
  });
  const a = document.createElement('a');
  a.href = `/api/export?${qs.toString()}`;
  a.download = '';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function bindEvents() {
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.range = btn.getAttribute('data-range');
      state.selectedDate = null;
      savePrefs();
      renderAll();
    });
  });

  document.querySelectorAll('[data-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.metric = btn.getAttribute('data-metric');
      savePrefs();
      renderAll();
    });
  });

  document.querySelectorAll('[data-stack]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.stackMode = btn.getAttribute('data-stack');
      savePrefs();
      renderAll();
    });
  });

  document.querySelectorAll('[data-session-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.sessionFilter = btn.getAttribute('data-session-filter');
      state.showAllSessions = false;
      savePrefs();
      if (lastView) renderSessions(lastView);
      document.querySelectorAll('[data-session-filter]').forEach((b) => {
        b.classList.toggle('is-active', b.getAttribute('data-session-filter') === state.sessionFilter);
      });
    });
  });

  $('tu-session-search').addEventListener('input', (ev) => {
    state.sessionSearch = ev.target.value || '';
    state.showAllSessions = false;
    if (lastView) renderSessions(lastView);
  });

  document.querySelectorAll('[data-model-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.modelGroupMode = btn.getAttribute('data-model-group');
      savePrefs();
      if (lastView) renderModelTable(lastView);
    });
  });

  $('tu-model-search').addEventListener('input', (ev) => {
    state.modelSearch = ev.target.value || '';
    if (lastView) renderModelTable(lastView);
  });

  $('tu-export-models-csv-btn').addEventListener('click', exportModelsCsv);

  $('tu-theme-btn').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
    savePrefs();
  });

  $('tu-refresh-btn').addEventListener('click', () => fetchSnapshot(true));
  $('tu-export-csv-btn').addEventListener('click', () => triggerExport('csv'));
  $('tu-export-json-btn').addEventListener('click', () => triggerExport('json'));

  $('tu-back-all-btn').addEventListener('click', () => {
    state.selectedAgent = 'all';
    state.showAllSessions = false;
    savePrefs();
    renderAll();
  });

  $('tu-kpi-peak-card').addEventListener('click', () => {
    const peakDate = $('tu-kpi-peak-card').dataset.peakDate;
    if (!peakDate) return;
    state.selectedDate = state.selectedDate === peakDate ? null : peakDate;
    renderAll();
  });

  $('tu-share-btn').addEventListener('click', openShareModal);
  $('tu-share-close-btn').addEventListener('click', closeShareModal);
  $('tu-share-modal').addEventListener('click', (ev) => {
    if (ev.target === $('tu-share-modal')) closeShareModal();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !$('tu-share-modal').hidden) closeShareModal();
  });

  document.querySelectorAll('[data-card-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.cardTheme = btn.getAttribute('data-card-theme');
      updateShareCardPreview();
    });
  });

  $('tu-share-dl-btn').addEventListener('click', () => {
    if (!state.sharePngDataUrl) return;
    const a = document.createElement('a');
    a.href = state.sharePngDataUrl;
    a.download = `ai-token-usage-${state.selectedAgent}-${state.snapshot?.today || 'card'}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  $('tu-share-save-btn').addEventListener('click', async () => {
    if (!state.sharePngDataUrl || state.shareSaving) return;
    state.shareSaving = true;
    const btn = $('tu-share-save-btn');
    const st = $('tu-share-status');
    btn.disabled = true;
    st.className = 'tu-modal-status';
    st.textContent = '正在保存到 Pictures\\AI-Token-Usage ...';
    try {
      const res = await fetch('/api/save-share-card', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dataUrl: state.sharePngDataUrl,
          scope: state.selectedAgent,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
      st.className = 'tu-modal-status is-ok';
      st.textContent = `已保存至：${json.path}`;
    } catch (err) {
      st.className = 'tu-modal-status is-err';
      st.textContent = `保存失败：${err instanceof Error ? err.message : String(err)}`;
    } finally {
      state.shareSaving = false;
      btn.disabled = false;
    }
  });
}

function connectLifecycleStream() {
  try {
    const es = new EventSource('/api/events');
    window.addEventListener('beforeunload', () => {
      try {
        es.close();
      } catch {
        // ignore
      }
    });
  } catch {
    // non-fatal
  }
}

// Init
applyTheme(state.theme);
bindEvents();
connectLifecycleStream();
fetchSnapshot(false);

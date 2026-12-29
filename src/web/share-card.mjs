export function formatCompact(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000_000) return `${Math.round(n / 10_000).toLocaleString('zh-CN')}万`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

export function formatCredit(v) {
  if (!Number.isFinite(v) || v <= 0) return '0';
  return v >= 1000
    ? v.toLocaleString('zh-CN', { maximumFractionDigits: 1 })
    : v.toFixed(2).replace(/\.?0+$/, '');
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function renderShareCardPng({
  snapshot,
  view,
  selectedAgent,
  rangeLabel,
  metric,
  cardTheme = 'dark',
  heatmapWeeks = [],
  getHeatLevel,
}) {
  const W = 1200;
  const H = 680;
  const scale = 2;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = H * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const isDark = cardTheme !== 'light';
  const palette = isDark
    ? {
        bg: '#0b0c0e',
        card: '#13161c',
        border: 'rgba(255,255,255,0.09)',
        text: '#f8fafc',
        muted: '#94a3b8',
        subtle: '#64748b',
        accent: '#10b981',
        input: '#10b981',
        cache: '#38bdf8',
        output: '#f59e0b',
        track: '#1f242e',
        heat: ['#1b1f27', '#0e4429', '#006d32', '#26a641', '#39d353'],
      }
    : {
        bg: '#ffffff',
        card: '#f8f9fb',
        border: 'rgba(15,23,42,0.10)',
        text: '#0f172a',
        muted: '#475569',
        subtle: '#64748b',
        accent: '#059669',
        input: '#059669',
        cache: '#0284c7',
        output: '#d97706',
        track: '#e2e8f0',
        heat: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
      };

  const fontSans =
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';

  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, W, H);

  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1.5;
  roundRect(ctx, 16, 16, W - 32, H - 32, 18);
  ctx.stroke();

  const agentObj =
    selectedAgent !== 'all'
      ? snapshot.agents.find((a) => a.id === selectedAgent)
      : null;

  // Header
  ctx.fillStyle = agentObj ? agentObj.color : palette.accent;
  ctx.beginPath();
  ctx.arc(52, 58, 6, 0, Math.PI * 2);
  ctx.fill();

  const cardTitle = agentObj
    ? `${agentObj.name} · Token 用量档案`
    : '全机 AI Agent Token 用量总览';
  ctx.fillStyle = palette.text;
  ctx.font = `700 24px ${fontSans}`;
  ctx.fillText(cardTitle, 70, 66);

  const metricLabel =
    metric === 'uncached' ? '剔除缓存净增' : '含缓存总计';
  const creditPart =
    view.credit > 0 ? `  ·  WorkBuddy 实扣 ${formatCredit(view.credit)} 积分` : '';
  ctx.fillStyle = palette.muted;
  ctx.font = `500 13.5px ${fontSans}`;
  ctx.fillText(
    `${rangeLabel}  ·  ${metricLabel}${creditPart}  ·  ${snapshot.timeZone}`,
    70,
    90
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = palette.subtle;
  ctx.font = `500 13px ${fontSans}`;
  ctx.fillText(`截至 ${snapshot.today}`, W - 46, 66);
  ctx.fillText(
    `本地离线统计 · ${view.sessionCount} 会话`,
    W - 46,
    88
  );
  ctx.textAlign = 'left';

  // 4 KPI Cards
  const kpiY = 114;
  const kpiH = 104;
  const gap = 16;
  const kpiW = (W - 92 - gap * 3) / 4;

  const kpis = [
    {
      label: view.selectedDate
        ? `${view.selectedDate} 消耗`
        : `${rangeLabel}消耗`,
      value: formatCompact(view.totalMetric),
      sub: `调用 ${view.requests.toLocaleString('zh-CN')} 次 · 活跃 ${view.activeDays} 天`,
    },
    {
      label: '今日消耗',
      value: formatCompact(view.todayMetric),
      sub: `缓存命中 ${(view.cacheHitRate * 100).toFixed(1)}%`,
    },
    {
      label: '单日峰值',
      value: formatCompact(view.peakValue),
      sub: view.peakDate ? `峰值日 ${view.peakDate}` : '暂无记录',
    },
    {
      label: '连续活跃',
      value: `${view.streaks.current} 天`,
      sub: `最长 ${view.streaks.best} 天 · 累计 ${view.streaks.activeDays} 天`,
    },
  ];

  kpis.forEach((item, idx) => {
    const x = 46 + idx * (kpiW + gap);
    ctx.fillStyle = palette.card;
    roundRect(ctx, x, kpiY, kpiW, kpiH, 12);
    ctx.fill();
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.muted;
    ctx.font = `600 12px ${fontSans}`;
    ctx.fillText(item.label, x + 18, kpiY + 28);

    ctx.fillStyle = palette.text;
    ctx.font = `700 30px ${fontSans}`;
    ctx.fillText(item.value, x + 18, kpiY + 66);

    ctx.fillStyle = palette.subtle;
    ctx.font = `500 12px ${fontSans}`;
    ctx.fillText(item.sub, x + 18, kpiY + 88);
  });

  // 52-Week Heatmap
  const hmX = 46;
  const hmY = 236;
  const hmW = W - 92;
  const hmH = 192;
  ctx.fillStyle = palette.card;
  roundRect(ctx, hmX, hmY, hmW, hmH, 12);
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  ctx.fillStyle = palette.text;
  ctx.font = `600 14px ${fontSans}`;
  ctx.fillText('52 周每日活动热力图', hmX + 18, hmY + 28);

  const weeksToDraw = heatmapWeeks.slice(-52);
  const cols = Math.max(weeksToDraw.length, 1);
  const cellGap = 4;
  const gridLeft = hmX + 52;
  const gridTop = hmY + 56;
  const availW = hmW - 70;
  const cellSize = Math.min(15, Math.floor((availW - (cols - 1) * cellGap) / cols));

  ctx.fillStyle = palette.subtle;
  ctx.font = `500 10.5px ${fontSans}`;
  const dayNames = { 0: '周一', 2: '周三', 4: '周五' };
  for (const [rowIdx, label] of Object.entries(dayNames)) {
    ctx.fillText(
      label,
      hmX + 18,
      gridTop + Number(rowIdx) * (cellSize + cellGap) + cellSize - 2
    );
  }

  let lastMonth = '';
  weeksToDraw.forEach((week, colIdx) => {
    const cx = gridLeft + colIdx * (cellSize + cellGap);
    const firstValid = week.find((c) => c && !c.future);
    if (firstValid) {
      const m = firstValid.date.slice(0, 7);
      if (m !== lastMonth && (colIdx === 0 || Number(firstValid.date.slice(8, 10)) <= 7)) {
        lastMonth = m;
        ctx.fillStyle = palette.subtle;
        ctx.font = `500 10.5px ${fontSans}`;
        ctx.fillText(`${Number(m.slice(5, 7))}月`, cx, gridTop - 9);
      }
    }

    week.forEach((cell, rowIdx) => {
      if (!cell || cell.future) return;
      const cy = gridTop + rowIdx * (cellSize + cellGap);
      const level = getHeatLevel(cell.value);
      ctx.fillStyle = palette.heat[level];
      roundRect(ctx, cx, cy, cellSize, cellSize, 3);
      ctx.fill();
    });
  });

  // Heatmap legend
  const legY = hmY + 18;
  ctx.fillStyle = palette.subtle;
  ctx.font = `500 11px ${fontSans}`;
  ctx.textAlign = 'right';
  ctx.fillText('多', hmX + hmW - 18, legY + 9);
  for (let i = 4; i >= 0; i--) {
    ctx.fillStyle = palette.heat[i];
    roundRect(ctx, hmX + hmW - 44 - (4 - i) * 14, legY, 10, 10, 2);
    ctx.fill();
  }
  ctx.fillStyle = palette.subtle;
  ctx.fillText('少', hmX + hmW - 108, legY + 9);
  ctx.textAlign = 'left';

  // Bottom Left: Per-Agent Breakdown (in 'all' view) OR Top Models (in single agent view)
  const botY = 446;
  const botH = 198;
  const leftW = 640;
  const rightW = W - 92 - leftW - 16;

  ctx.fillStyle = palette.card;
  roundRect(ctx, 46, botY, leftW, botH, 12);
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  const showAgentsLeft = selectedAgent === 'all' && view.agentCards.length > 0;
  ctx.fillStyle = palette.text;
  ctx.font = `600 14px ${fontSans}`;
  ctx.fillText(showAgentsLeft ? '各 Agent 用量分布' : 'Top 模型分布', 64, botY + 28);

  const items = showAgentsLeft
    ? view.agentCards.slice(0, 4).map((a) => ({
        name: a.name,
        val: a.metricValue,
        color: a.color,
        extra: a.credit > 0 ? ` · ${formatCredit(a.credit)} 积分` : '',
      }))
    : view.models.slice(0, 4).map((m, idx) => ({
        name: m.model,
        val: m.metricValue,
        color: idx === 0 ? palette.accent : idx === 1 ? palette.cache : palette.output,
        extra: '',
      }));

  const maxItemVal = items[0]?.val || 1;
  items.forEach((item, idx) => {
    const ry = botY + 52 + idx * 35;
    const pct = view.totalMetric > 0 ? ((item.val / view.totalMetric) * 100).toFixed(1) : '0.0';
    ctx.fillStyle = palette.text;
    ctx.font = `500 12.5px ${fontSans}`;
    ctx.fillText(item.name, 64, ry + 11);

    ctx.textAlign = 'right';
    ctx.fillStyle = palette.muted;
    ctx.font = `600 12.5px ${fontSans}`;
    ctx.fillText(`${formatCompact(item.val)} (${pct}%)${item.extra}`, 46 + leftW - 18, ry + 11);
    ctx.textAlign = 'left';

    const barW = leftW - 36;
    ctx.fillStyle = palette.track;
    roundRect(ctx, 64, ry + 18, barW, 7, 3.5);
    ctx.fill();

    const fillW = Math.max(6, (item.val / maxItemVal) * barW);
    ctx.fillStyle = item.color;
    roundRect(ctx, 64, ry + 18, fillW, 7, 3.5);
    ctx.fill();
  });

  // Bottom Right: Token Composition + Cache Ring
  const rx = 46 + leftW + 16;
  ctx.fillStyle = palette.card;
  roundRect(ctx, rx, botY, rightW, botH, 12);
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.stroke();

  ctx.fillStyle = palette.text;
  ctx.font = `600 14px ${fontSans}`;
  ctx.fillText('Token 构成与缓存命中', rx + 18, botY + 28);

  const ringCx = rx + 82;
  const ringCy = botY + 116;
  const radius = 44;
  ctx.lineWidth = 10;
  ctx.strokeStyle = palette.track;
  ctx.beginPath();
  ctx.arc(ringCx, ringCy, radius, 0, Math.PI * 2);
  ctx.stroke();

  const hitAngle = Math.max(0, Math.min(1, view.cacheHitRate)) * Math.PI * 2;
  ctx.strokeStyle = palette.cache;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(ringCx, ringCy, radius, -Math.PI / 2, -Math.PI / 2 + hitAngle);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.fillStyle = palette.text;
  ctx.font = `700 18px ${fontSans}`;
  ctx.fillText(`${(view.cacheHitRate * 100).toFixed(1)}%`, ringCx, ringCy + 4);
  ctx.fillStyle = palette.subtle;
  ctx.font = `500 10.5px ${fontSans}`;
  ctx.fillText('缓存命中', ringCx, ringCy + 20);
  ctx.textAlign = 'left';

  const brX = rx + 152;
  const rows = [
    { label: '缓存命中', val: view.cacheRead, color: palette.cache },
    { label: '新增输入', val: view.input, color: palette.input },
    { label: '模型输出', val: view.output, color: palette.output },
  ];
  rows.forEach((row, idx) => {
    const y = botY + 72 + idx * 38;
    ctx.fillStyle = row.color;
    roundRect(ctx, brX, y - 9, 10, 10, 2.5);
    ctx.fill();

    ctx.fillStyle = palette.muted;
    ctx.font = `500 12.5px ${fontSans}`;
    ctx.fillText(row.label, brX + 18, y);

    ctx.textAlign = 'right';
    ctx.fillStyle = palette.text;
    ctx.font = `700 13.5px ${fontSans}`;
    ctx.fillText(formatCompact(row.val), rx + rightW - 20, y);
    ctx.textAlign = 'left';
  });

  if (view.thinking > 0) {
    ctx.fillStyle = palette.subtle;
    ctx.font = `500 11px ${fontSans}`;
    ctx.fillText(`含思考消耗 ${formatCompact(view.thinking)}`, brX, botY + 178);
  }

  return canvas.toDataURL('image/png');
}

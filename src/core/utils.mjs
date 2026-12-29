import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
export const DATA_DIR = path.join(PROJECT_ROOT, 'data');
export const LEDGER_PATH = path.join(DATA_DIR, 'usage_ledger.sqlite');
export const EDGE_PROFILE_DIR = path.join(DATA_DIR, 'edge-profile');

export const AGENT_CATALOG = [
  {
    id: 'workbuddy',
    name: 'WorkBuddy',
    shortName: 'WorkBuddy',
    color: '#38bdf8',
    colorSoft: 'rgba(56, 189, 248, 0.16)',
    hasCredit: true,
    order: 1,
  },
  {
    id: 'antigravity',
    name: 'Antigravity',
    shortName: 'Antigravity',
    color: '#10b981',
    colorSoft: 'rgba(16, 185, 129, 0.16)',
    hasCredit: false,
    order: 2,
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    shortName: 'OpenCode',
    color: '#a78bfa',
    colorSoft: 'rgba(167, 139, 250, 0.16)',
    hasCredit: false,
    order: 3,
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    shortName: 'Claude Code',
    color: '#f59e0b',
    colorSoft: 'rgba(245, 158, 11, 0.16)',
    hasCredit: false,
    order: 4,
  },
  {
    id: 'codex',
    name: 'Codex',
    shortName: 'Codex',
    color: '#ec4899',
    colorSoft: 'rgba(236, 72, 153, 0.16)',
    hasCredit: false,
    order: 5,
  },
];

export const AGENT_META_MAP = Object.fromEntries(
  AGENT_CATALOG.map((item) => [item.id, item])
);

export function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

export function safeNonNegInt(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.round(value);
}

export function safeNonNegFloat(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return value;
}

export function resolveTimeZone(requested) {
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  if (!requested || typeof requested !== 'string') {
    return fallback;
  }
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: requested }).format(new Date());
    return requested;
  } catch {
    return fallback;
  }
}

export function createDateFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

export function formatLocalDate(tsOrDate, formatter) {
  const date = tsOrDate instanceof Date ? tsOrDate : new Date(tsOrDate);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return formatter.format(date);
}

export function parseTimestampMs(raw, fallbackMs = Date.now()) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // Handle Unix seconds vs milliseconds
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum) && asNum > 0) {
      return asNum < 10_000_000_000 ? Math.round(asNum * 1000) : Math.round(asNum);
    }
    const ms = Date.parse(raw);
    if (!Number.isNaN(ms) && ms > 0) {
      return ms;
    }
  }
  return fallbackMs;
}

export function canonicalizeModelName(raw) {
  if (!raw || typeof raw !== 'string') return '未知模型';
  const s = raw.trim();
  if (!s || s === 'unknown') return '未知模型';

  const lower = s.toLowerCase();
  const tierMatch = lower.match(/\b(xhigh|high|medium|low)\b/);
  const tierMap = { xhigh: 'XHigh', high: 'High', medium: 'Medium', low: 'Low' };
  const tier = tierMatch ? ` (${tierMap[tierMatch[1]]})` : '';

  if (lower.includes('neon')) return `Gemini 4 Neon${tier}`;
  if (lower.includes('carbon')) return `Gemini 4 Carbon${tier}`;
  if (lower.includes('hydrogen')) return `Gemini 4 Hydrogen${tier}`;
  if (lower.includes('helium')) return `Gemini Helium${tier}`;

  if (lower.includes('claude')) {
    const verMatch = lower.match(/(\d+)[.-](\d+)/);
    const ver = verMatch ? ` ${verMatch[1]}.${verMatch[2]}` : '';
    if (lower.includes('opus')) return `Claude Opus${ver}${tier}`;
    if (lower.includes('sonnet')) return `Claude Sonnet${ver}${tier}`;
    if (lower.includes('haiku')) return `Claude Haiku${ver}${tier}`;
  }

  if (lower === 'deepseek-v4.1-flash-free') return 'DeepSeek-V4.1-Flash (Free)';
  if (lower === 'deepseek-v4.1-flash') return 'DeepSeek-V4.1-Flash';
  if (lower === 'deepseek-flash') return 'DeepSeek-Flash';
  if (lower === 'deepseek-chat') return 'DeepSeek-Chat';
  if (lower === 'deepseek-reasoner') return 'DeepSeek-Reasoner';

  return s;
}

export function cleanTitle(raw, maxLen = 72) {
  if (typeof raw !== 'string') return '';
  const match = raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const base = match ? match[1] : raw;
  const cleaned = base
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
}

export function formatCompactNumber(n) {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}亿`;
  if (n >= 10_000_000) return `${Math.round(n / 10_000).toLocaleString('zh-CN')}万`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)}万`;
  return Math.round(n).toLocaleString('zh-CN');
}

export function walkFiles(dir, predicate, out = []) {
  if (!dir || !fs.existsSync(dir)) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, predicate, out);
    } else if (ent.isFile() && predicate(full, ent.name)) {
      out.push(full);
    }
  }
  return out;
}

export function parseDateDaysUtc(dateStr) {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) {
    return null;
  }
  return Math.floor(Date.UTC(parts[0], parts[1] - 1, parts[2]) / 86_400_000);
}

export function computeStreaks(sortedActiveDates, todayStr) {
  if (sortedActiveDates.length === 0) {
    return { current: 0, best: 0, activeDays: 0 };
  }

  const dayNumbers = sortedActiveDates
    .map(parseDateDaysUtc)
    .filter((v) => v !== null);

  if (dayNumbers.length === 0) {
    return { current: 0, best: 0, activeDays: 0 };
  }

  let best = 1;
  let run = 1;
  for (let i = 1; i < dayNumbers.length; i++) {
    if (dayNumbers[i] === dayNumbers[i - 1] + 1) {
      run += 1;
      if (run > best) best = run;
    } else if (dayNumbers[i] > dayNumbers[i - 1] + 1) {
      run = 1;
    }
  }

  const todayNum = parseDateDaysUtc(todayStr);
  const lastActiveNum = dayNumbers[dayNumbers.length - 1];
  let current = 0;

  if (todayNum !== null && todayNum - lastActiveNum <= 1) {
    current = 1;
    for (let i = dayNumbers.length - 2; i >= 0; i--) {
      if (dayNumbers[i + 1] - dayNumbers[i] === 1) {
        current += 1;
      } else {
        break;
      }
    }
  }

  return {
    current,
    best,
    activeDays: dayNumbers.length,
  };
}

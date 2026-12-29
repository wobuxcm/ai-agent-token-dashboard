import fs from 'node:fs';
import path from 'node:path';
import { syncAllSources } from '../core/collector.mjs';
import { DATA_DIR, ensureDir } from '../core/utils.mjs';

const start = Date.now();
const result = syncAllSources();
const elapsedMs = Date.now() - start;

const addedTotal = result.syncResults.reduce((acc, r) => acc + r.newlyAdded, 0);
const ledgerTotal = result.syncResults.reduce((acc, r) => acc + r.totalInLedger, 0);

const line = `[${result.syncedAt}] Archive OK in ${elapsedMs}ms | ledger=${ledgerTotal} (+${addedTotal} new) | ${result.syncResults
  .map((r) => `${r.agent}:${r.totalInLedger}(+${r.newlyAdded})`)
  .join(', ')}`;

console.log(line);

// Keep lightweight rolling log (max ~200 lines) for scheduled task verification
try {
  ensureDir(DATA_DIR);
  const logPath = path.join(DATA_DIR, 'archive.log');
  let lines = [];
  if (fs.existsSync(logPath)) {
    lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
  }
  lines.push(line);
  if (result.warnings.length > 0) {
    lines.push(`  WARN: ${result.warnings.join('; ')}`);
  }
  if (lines.length > 200) {
    lines = lines.slice(-200);
  }
  fs.writeFileSync(logPath, lines.join('\n') + '\n', 'utf8');
} catch {
  // non-fatal
}

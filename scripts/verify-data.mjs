import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { collectAndBuildSnapshot, syncAllSources } from '../src/core/collector.mjs';
import {
  collectAntigravityPluginSnapshot,
  syncSingleAntigravitySession,
} from '../src/core/antigravity-plugin-bridge.mjs';
import { openLedger, readLedgerData, syncAgentToLedger } from '../src/core/ledger.mjs';
import { formatCompactNumber } from '../src/core/utils.mjs';

console.log('=== 1. First sync & snapshot ===');
const t0 = Date.now();
const sync1 = syncAllSources();
const t1 = Date.now();
console.log(`Sync #1 finished in ${t1 - t0}ms`);
for (const r of sync1.syncResults) {
  console.log(`  - ${r.agent}: scanned=${r.scannedRecords}, ledger=${r.totalInLedger}, added=${r.newlyAdded}`);
}
if (sync1.warnings.length) {
  console.log('  Warnings:', sync1.warnings);
}

console.log('\n=== 2. Live re-sync check (Sync #2) ===');
const sync2 = syncAllSources();
for (const r of sync2.syncResults) {
  console.log(`  - ${r.agent}: scanned=${r.scannedRecords}, ledger=${r.totalInLedger}, added=${r.newlyAdded}`);
  // Non-active agents must stay 0; Antigravity itself is currently running this session so <= 10 live steps is expected
  if (r.agent !== 'antigravity') {
    assert.equal(r.newlyAdded, 0, `${r.agent} second sync must add 0 duplicates`);
  } else {
    assert.ok(r.newlyAdded <= 10, `Antigravity unexpected duplicate growth: ${r.newlyAdded}`);
  }
}

console.log('\n=== 3. Snapshot summary & cross-dashboard Antigravity parity ===');
const snap = collectAndBuildSnapshot({ sync: false });
const pluginSnap = collectAntigravityPluginSnapshot({ sync: false, timeZone: snap.timeZone });
console.log(`TimeZone: ${snap.timeZone} | Today: ${snap.today}`);
console.log(
  `ALL TOTAL: ${formatCompactNumber(snap.totals.all)} (input=${formatCompactNumber(
    snap.totals.input
  )}, cacheRead=${formatCompactNumber(snap.totals.cacheRead)}, output=${formatCompactNumber(
    snap.totals.output
  )}, thinking=${formatCompactNumber(snap.totals.thinking)}, hit=${(
    snap.totals.cacheHitRate * 100
  ).toFixed(1)}%, credit=${snap.totals.credit})`
);
console.log(`Active days: ${snap.totals.activeDays} | Streaks: current=${snap.streaks.current}, best=${snap.streaks.best}`);
console.log('\nPer-Agent Breakdown:');
for (const ag of snap.agents) {
  const share = snap.totals.all > 0 ? ((ag.all / snap.totals.all) * 100).toFixed(1) : '0.0';
  console.log(
    `  * ${ag.name.padEnd(12)} ${formatCompactNumber(ag.all).padStart(8)} (${share.padStart(5)}%) | sessions=${ag.sessions} | req=${ag.requests} | hit=${(
      ag.cacheHitRate * 100
    ).toFixed(1)}%${ag.credit > 0 ? ` | credit=${ag.credit}` : ''}`
  );
}
console.log('\nSource Statuses:');
for (const st of snap.sourceStatuses) {
  console.log(`  [${st.kind}] ${st.name}: ${st.detail}`);
}

// Sanity check: sum of per-agent totals === global totals
const sumAgentsAll = snap.agents.reduce((acc, a) => acc + a.all, 0);
assert.equal(sumAgentsAll, snap.totals.all, 'Sum of agent totals must equal global total');

// Cross-dashboard parity check: Desktop Antigravity totals === Antigravity plugin totals (0 drift)
const desktopAg = snap.agents.find((a) => a.id === 'antigravity');
assert.equal(pluginSnap.ledgerBacked, true, 'Plugin snapshot must be ledger-backed');
if (desktopAg) {
  assert.equal(
    pluginSnap.totals.all,
    desktopAg.all,
    `Plugin Antigravity total (${pluginSnap.totals.all}) must exactly equal desktop total (${desktopAg.all})`
  );
  assert.equal(
    pluginSnap.totals.uncached,
    desktopAg.uncached,
    `Plugin Antigravity uncached (${pluginSnap.totals.uncached}) must exactly equal desktop uncached (${desktopAg.uncached})`
  );
  assert.equal(
    pluginSnap.totals.requests,
    desktopAg.requests,
    `Plugin Antigravity requests (${pluginSnap.totals.requests}) must match desktop requests (${desktopAg.requests})`
  );
  console.log(
    `\nParity check PASSED: Desktop AG (${formatCompactNumber(desktopAg.all)}) === Plugin AG (${formatCompactNumber(
      pluginSnap.totals.all
    )}), archived=${pluginSnap.archivedSessionCount}`
  );
} else {
  console.log('\nParity check SKIPPED: No local Antigravity records found on this machine (running isolated tests next).');
}

console.log('\n=== 4. Anti-delete archive & single-session hook tests (isolated temp DB) ===');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-ledger-test-'));
const tmpDbPath = path.join(tmpDir, 'test.sqlite');
const tmpAgDir = path.join(tmpDir, 'fake-antigravity');
try {
  const db = openLedger(tmpDbPath);
  const s1 = [{ sessionId: 's-keep', title: 'Keep Session', isSubagent: false, parentSessionId: '', firstTs: 1700000000000, lastTs: 1700000005000 }];
  const s2 = [{ sessionId: 's-del', title: 'Deleted Session', isSubagent: false, parentSessionId: '', firstTs: 1700000010000, lastTs: 1700000020000 }];
  const r1 = [{ callKey: 'k1', sessionId: 's-keep', timestampMs: 1700000000000, model: 'test-m', input: 100, cacheCreate: 0, cacheRead: 900, output: 50, thinking: 10, credit: 0 }];
  const r2 = [{ callKey: 'k2', sessionId: 's-del', timestampMs: 1700000010000, model: 'test-m', input: 200, cacheCreate: 0, cacheRead: 1800, output: 100, thinking: 20, credit: 0 }];

  syncAgentToLedger(db, 'antigravity', [...s1, ...s2], [...r1, ...r2]);
  // Deterministic idempotency check
  const idem = syncAgentToLedger(db, 'antigravity', [...s1, ...s2], [...r1, ...r2]);
  assert.equal(idem.newlyAdded, 0, 'Deterministic re-sync must add 0 duplicates');
  assert.equal(idem.totalInLedger, 2, 'Deterministic re-sync must keep exact record count');
  // Simulate host deleting s-del
  syncAgentToLedger(db, 'antigravity', s1, r1);
  const after = readLedgerData(db);
  db.close();

  assert.equal(after.records.length, 2, 'Deleted host session records must stay in ledger');
  const delSess = after.sessions.find((s) => s.session_id === 's-del');
  const keepSess = after.sessions.find((s) => s.session_id === 's-keep');
  assert.equal(delSess.active_in_source, 0, 'Deleted host session must be flagged archived (active_in_source=0)');
  assert.equal(keepSess.active_in_source, 1, 'Active host session must remain active_in_source=1');

  // Verify plugin bridge preserves deleted session and exposes isArchived=true
  const isoSnap = collectAntigravityPluginSnapshot({ sync: false, ledgerPath: tmpDbPath });
  assert.equal(isoSnap.totals.all, 3150, 'Plugin bridge must include deleted session tokens');
  assert.equal(isoSnap.archivedSessionCount, 1, 'Plugin bridge must count archived session');
  assert.equal(
    isoSnap.sessions.find((s) => s.id === 's-del')?.isArchived,
    true,
    'Deleted session must have isArchived=true in plugin snapshot'
  );

  // Verify single-session Stop hook sync works and never marks existing active sessions as archived
  const hookCid = 's-hook-live';
  const hookLogDir = path.join(tmpAgDir, 'brain', hookCid, '.system_generated', 'logs');
  fs.mkdirSync(hookLogDir, { recursive: true });
  fs.writeFileSync(
    path.join(hookLogDir, 'transcript.jsonl'),
    [
      JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>Hook test title</USER_REQUEST>' }),
      JSON.stringify({
        type: 'MODEL_RESPONSE',
        model: 'Gemini Neon (High)',
        input_tokens: 300,
        cache_read_tokens: 1200,
        output_tokens: 150,
        created_at: '2026-12-28T12:00:00.000Z',
      }),
    ].join('\n'),
    'utf8'
  );

  const hookSync1 = syncSingleAntigravitySession(hookCid, {
    ledgerPath: tmpDbPath,
    antigravityDir: tmpAgDir,
  });
  assert.equal(hookSync1.synced, true, 'Single-session hook must sync new session');
  assert.equal(hookSync1.newlyAdded, 1, 'Single-session hook must insert 1 record');

  const hookSync2 = syncSingleAntigravitySession(hookCid, {
    ledgerPath: tmpDbPath,
    antigravityDir: tmpAgDir,
  });
  assert.equal(hookSync2.newlyAdded, 0, 'Repeated single-session hook must be idempotent');

  // Confirm s-keep stayed active_in_source=1 (not falsely marked archived by single-session hook)
  const dbCheck = openLedger(tmpDbPath);
  const checkKeep = dbCheck
    .prepare("SELECT active_in_source FROM sessions WHERE agent = 'antigravity' AND session_id = 's-keep'")
    .get();
  dbCheck.close();
  assert.equal(checkKeep.active_in_source, 1, 'Single-session hook must NOT mark other active sessions archived');

  // Simulate host immediately deleting s-hook-live right after Stop hook ran
  fs.rmSync(tmpAgDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmpAgDir, 'conversations'), { recursive: true });
  const afterHookDelete = collectAntigravityPluginSnapshot({
    sync: true,
    ledgerPath: tmpDbPath,
    antigravityDir: tmpAgDir,
  });
  const hookSessAfter = afterHookDelete.sessions.find((s) => s.id === hookCid);
  assert.ok(hookSessAfter, 'Session synced by Stop hook must survive immediate deletion');
  assert.equal(hookSessAfter.all, 1650, 'Survived Stop-hook session must preserve exact tokens');
  assert.equal(hookSessAfter.isArchived, true, 'Deleted Stop-hook session must become archived');
  console.log('Anti-delete & Stop-hook preservation tests PASSED!');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

console.log('\nALL VERIFICATION CHECKS PASSED!');

import { syncSingleAntigravitySession } from '../core/antigravity-plugin-bridge.mjs';

const verbose = process.argv.includes('--verbose');

function readStdinText(timeoutMs = 1200) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('');
      return;
    }

    let data = '';
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };

    const timer = setTimeout(() => {
      try {
        process.stdin.pause();
      } catch {
        // ignore
      }
      finish(data);
    }, timeoutMs);

    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => {
      data += chunk;
    });
    process.stdin.on('end', () => finish(data));
    process.stdin.on('error', () => finish(data));
  });
}

async function main() {
  const startedAt = Date.now();
  try {
    const raw = (await readStdinText()).trim();
    if (raw) {
      const payload = JSON.parse(raw);
      const conversationId =
        typeof payload?.conversationId === 'string' ? payload.conversationId.trim() : '';
      if (conversationId) {
        const res = syncSingleAntigravitySession(conversationId);
        if (verbose) {
          process.stderr.write(
            `[archive-ag-hook] cid=${conversationId} synced=${res.synced} scanned=${res.scannedRecords} added=${res.newlyAdded} elapsed=${Date.now() - startedAt}ms\n`
          );
        }
      }
    }
  } catch (err) {
    if (verbose) {
      process.stderr.write(
        `[archive-ag-hook] ignored error: ${err instanceof Error ? err.message : String(err)}\n`
      );
    }
  } finally {
    // Always fail-open with valid empty Stop hook JSON so the agent loop is never blocked.
    process.stdout.write('{}\n');
  }
}

main();

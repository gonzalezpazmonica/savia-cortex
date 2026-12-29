// Preloaded in a `cortex batch` process to stop or observe it at a fixed point. Test support only.
// CORTEX_BATCH_HOOK is `kill-before-ledger`, `kill-before-commit`, `kill-after-commit` or
// `read-before-commit` (which writes what a reader in another process sees to CORTEX_BATCH_HOOK_OUT).
import { HANG_MS } from './hang.ts';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.ts';

const mode = process.env.CORTEX_BATCH_HOOK;

function die(): never {
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
  process.exit(3);
}

if (mode === 'kill-before-ledger') {
  (Store.prototype as unknown as {recordWithdrawn: () => void}).recordWithdrawn = die;
} else {
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (sql.trim() !== 'COMMIT') return exec.call(this, sql);
    if (mode === 'kill-before-commit') die();
    if (mode === 'read-before-commit') {
      const reader = fileURLToPath(new URL('./batch_reader.ts', import.meta.url));
      const seen = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
        reader, process.argv[4], process.env.CORTEX_BATCH_QUERY ?? ''], {encoding: 'utf8', timeout: HANG_MS});
      writeFileSync(process.env.CORTEX_BATCH_HOOK_OUT!, seen.stdout || JSON.stringify({error: seen.stderr}));
    }
    exec.call(this, sql);
    if (mode === 'kill-after-commit') die();
  } as typeof exec;
}

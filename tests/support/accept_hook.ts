// Preloaded in a `cortex proposals` process to cut it at a chosen step, with SIGKILL. Test support only.
// Every step of node:sqlite that can write (exec, StatementSync.run), every ledger append and the first line of
// output is one numbered step. CORTEX_KILL_AT=<n> kills before step n; CORTEX_KILL_AFTER=<n> right after
// it. CORTEX_STEPS names a file that gets one line per step, so a test can tell where the cut fell.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync, StatementSync } from 'node:sqlite';

const at = Number(process.env.CORTEX_KILL_AT ?? 0);
const after = Number(process.env.CORTEX_KILL_AFTER ?? 0);
const append = fs.appendFileSync;
let step = 0;

function die(): never {
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  process.exit(3);
}

function cut<T>(label: string, run: () => T): T {
  const n = ++step;
  if (process.env.CORTEX_STEPS) append(process.env.CORTEX_STEPS, `${label}\n`);
  if (n === at) die();
  const value = run();
  if (n === after) die();
  return value;
}

const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
  // Connection settings write nothing: a cut there is the same state as the next one.
  if (/^PRAGMA (busy_timeout|secure_delete|max_page_count|cache_spill)/.test(sql.trim())) return exec.call(this, sql);
  return cut(`exec ${sql.trim().split(/\s+/).slice(0, 2).join(' ')}`, () => exec.call(this, sql));
};
const run = StatementSync.prototype.run;
StatementSync.prototype.run = function (this: StatementSync, ...args: never[]) {
  return cut(`run ${this.sourceSQL.trim().split(/\s+/).slice(0, 3).join(' ')}`, () => run.apply(this, args));
} as typeof run;
fs.appendFileSync = ((...args: Parameters<typeof append>) => cut('ledger', () => append(...args))) as typeof append;
syncBuiltinESMExports();
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = ((...args: Parameters<typeof write>) => cut('output', () => write(...args))) as typeof write;

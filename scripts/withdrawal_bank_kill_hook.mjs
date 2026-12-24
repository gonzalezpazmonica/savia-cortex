// Preloaded in a cortex process to cut it with SIGKILL at a named point. It imports nothing from
// src/. It watches what goes to node:sqlite:
//   BANK_KILL=before-commit  before the COMMIT of the transaction that wrote a receipt
//   BANK_KILL=after-commit   right after that COMMIT
//   BANK_KILL=second-commit  before the COMMIT that follows it (the proposal store, at acceptance)
//   BANK_KILL=restore        before the COMMIT of the transaction that wrote a restore mark
import { DatabaseSync, StatementSync } from 'node:sqlite';

const mode = process.env.BANK_KILL;
let armed = false;
let committed = false;

function die() {
  process.kill(process.pid, 'SIGKILL');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  process.exit(3);
}

const run = StatementSync.prototype.run;
StatementSync.prototype.run = function (...args) {
  const sql = this.sourceSQL;
  const mark = mode === 'restore' ? /INSERT OR REPLACE INTO cortex_meta/ : /INSERT INTO receipts/;
  const result = run.apply(this, args);
  if (mark.test(sql)) armed = true;
  return result;
};
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (sql.trim() !== 'COMMIT') return exec.call(this, sql);
  if (committed && mode === 'second-commit') die();
  if (armed && (mode === 'before-commit' || mode === 'restore')) die();
  const result = exec.call(this, sql);
  if (armed) {
    if (mode === 'after-commit') die();
    committed = true;
    armed = false;
  }
  return result;
};

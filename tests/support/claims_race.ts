// Preloaded into `cortex claims` by tests/claims_cli.test.ts: runs another process at one exact point of the command,
// once, so that what happens in between its checks and its write does not depend on timing. CLAIMS_RACE says where
// and what:
//   before-scan  the read snapshot of the notes is about to start;
//   after-scan   that snapshot has just been closed;
//   after-view   `group` has just read the claim.
// `run` are commands run to their end; `hold` starts a writer that keeps the write lock and, later, writes the line
// of a withdrawal in the ledger and commits.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { Store } from '../../src/store.ts';

type Race = {at: 'before-scan' | 'after-scan' | 'after-view'; run?: Array<{args: string[]; input: unknown}>;
  hold?: {database: string; ready: string; line: string}};

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

if (process.env.CLAIMS_HOLD) {
  // The writer: this same file, run on its own.
  const {database, ready, line} = JSON.parse(process.env.CLAIMS_HOLD) as NonNullable<Race['hold']>;
  const db = new DatabaseSync(database);
  db.exec('PRAGMA busy_timeout=10000');
  db.exec('BEGIN IMMEDIATE');
  writeFileSync(ready, '');
  sleep(1500);
  appendFileSync(`${database}.withdrawn`, `${line}\n`);
  db.exec('COMMIT');
  db.close();
} else if (process.env.CLAIMS_RACE) {
  const race = JSON.parse(process.env.CLAIMS_RACE) as Race;
  delete process.env.CLAIMS_RACE;
  let done = false;
  const fire = () => {
    if (done) return;
    done = true;
    for (const {args, input} of race.run ?? []) {
      const child = spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args], {input: JSON.stringify(input)});
      if (child.status !== 0) throw new Error(`race command failed: ${child.stderr}`);
    }
    if (race.hold) {
      spawn(process.execPath, [...FLAGS, fileURLToPath(import.meta.url)],
        {env: {...process.env, CLAIMS_HOLD: JSON.stringify(race.hold)}, stdio: 'ignore'}).unref();
      while (!existsSync(race.hold.ready)) sleep(10);
    }
  };
  const scanning = new WeakSet<DatabaseSync>();
  const {exec, close} = DatabaseSync.prototype;
  DatabaseSync.prototype.exec = function (sql: string) {
    if (sql === 'BEGIN') {
      scanning.add(this);
      if (race.at === 'before-scan') fire();
    }
    return exec.call(this, sql);
  };
  DatabaseSync.prototype.close = function () {
    close.call(this);
    if (scanning.has(this) && race.at === 'after-scan') fire();
  };
  const {reader} = Store.prototype;
  Store.prototype.reader = function (scope) {
    const reads = reader.call(this, scope);
    if (race.at !== 'after-view') return reads;
    return {...reads, explain: (input: unknown) => {
      const reply = reads.explain(input);
      fire();
      return reply;
    }};
  };
}

import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { revocation, saved, scope, workspace, type Workspace } from './support/sc014.ts';

// SC-014: a reader beside a withdrawal in progress does not take the database for an old copy, also
// when the write commits in the middle of the read. The writer is another process, held before COMMIT;
// the reader lets it go on exactly between its query of the live records and its reading of the note.

const TEXT = 'synthetic-marker';
const STORE = pathToFileURL(fileURLToPath(new URL('../src/store.ts', import.meta.url))).href;

const WRITER = `
const {existsSync, writeFileSync} = await import('node:fs');
const {Store} = await import(${JSON.stringify(STORE)});
const [db, dir, item] = process.argv.slice(1);
const wait = name => { while (!existsSync(dir + '/' + name)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); };
const store = new Store(db);
store.inBatch(${JSON.stringify(scope)}, steps => {
  steps.retire(JSON.parse(item));
  steps.watermark();
  writeFileSync(dir + '/held', '');
  wait('commit');
});
store.close();
writeFileSync(dir + '/committed', '');
wait('end');
`;

const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
function until(path: string) {
  const limit = Date.now() + HANG_MS;
  while (!existsSync(path)) {
    assert.ok(Date.now() < limit, 'the writer did not answer: ' + path);
    pause();
  }
}

// The mark of a live process, as the store writes it in its note.
const born = (pid: number) => {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]}`;
};

// What a reader is run through: `writeInProgress` is where it reads the note.
type Inside = {writeInProgress: () => number[] | undefined};

async function held(t: TestContext) {
  const w = workspace(t);
  const first = w.open();
  const id = saved(first, 'a', TEXT);
  first.close();
  const writer = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    '--input-type=module', '-e', WRITER, w.db, w.dir, JSON.stringify(revocation('r', id))],
    {stdio: ['ignore', 'ignore', 'inherit'], env: {...process.env, CORTEX_STATE_DIR: w.state}});
  t.after(() => { writer.kill('SIGKILL'); });
  until(join(w.dir, 'held'));
  const commit = () => { writeFileSync(join(w.dir, 'commit'), ''); until(join(w.dir, 'committed')); };
  return {w, id, writer, commit};
}

// `find` (SC-009) asks the ledger through the same code, so it is held to the same three cases.
const READS = ['search', 'find'] as const;

function readWith(w: Workspace, operation: typeof READS[number], beforeNote: (read: () => number[] | undefined) => number[] | undefined) {
  const store = w.open(w.db, {}, true);
  const inside = store as unknown as Inside;
  const read = inside.writeInProgress.bind(store);
  let ran = 0;
  inside.writeInProgress = () => (ran++ === 0 ? beforeNote(read) : read());
  const {hits} = store.execute(scope, operation, {query: TEXT, limit: 5}) as {hits: object[]};
  const warnings = store.warnings.map(warning => warning.warning);
  return {ran, hits: hits.length, warnings};
}

for (const operation of READS) {
  test(`${operation}: a withdrawal that commits between the query and the note is not taken for an old database`, async t => {
    const {w, commit} = await held(t);
    const seen = readWith(w, operation, read => { commit(); return read(); });
    assert.ok(seen.ran > 0, 'the reader never reached the note');
    assert.deepEqual([seen.warnings, seen.hits], [[], 0]);
  });

  test(`${operation}: nor when the note it then finds is of a later write that already counts the line`, async t => {
    const {w, writer, commit} = await held(t);
    const seen = readWith(w, operation, read => {
      commit();
      // The next write of another process: its note starts where the ledger is now.
      const note = w.db + '.withdrawing';
      const sizes = [statSync(w.db + '.withdrawn').size, Number.MAX_SAFE_INTEGER];
      writeFileSync(note, JSON.stringify({pid: writer.pid, born: born(writer.pid!), sizes}));
      return read();
    });
    assert.deepEqual([seen.warnings, seen.hits], [[], 0]);
  });

  test(`${operation}: a withdrawal that is still writing is not warned about and its record is still served`, async t => {
    const {w, commit} = await held(t);
    const seen = readWith(w, operation, read => read());
    assert.deepEqual([seen.warnings, seen.hits], [[], 1]);
    commit();
  });
}

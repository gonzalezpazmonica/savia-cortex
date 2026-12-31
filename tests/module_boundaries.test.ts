import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The store is split by responsibility so that work on one part does not touch the others: a read is added in
// reads.ts, a check of the file in open.ts and a table in schema.ts, and store.ts stays as it is.
const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PARTS = ['schema', 'open', 'ledger', 'bundle', 'reads', 'store'];
const scope = {principal: 'synthetic', namespace: 'one'};
const note = (key: string, text: string) =>
  ({source_ref: `synthetic:${key}`, observed_at: '2026-12-27T00:00:00Z', text, idempotency_key: key});

// Every local module a file names in an import or a re-export. `types` includes those that only bring types.
function imports(name: string, types: boolean): string[] {
  const source = readFileSync(join(SRC, `${name}.ts`), 'utf8');
  return [...new Set([...source.matchAll(/^(?:import|export)\s+(type\s)?[^;]*?from\s+'\.\/(\w+)\.ts';/gm)]
    .filter(found => types || !found[1]).map(found => found[2]))];
}

// A path that comes back to where it started, or undefined.
function cycle(from: string[], next: (name: string) => string[]): string[] | undefined {
  const done = new Set<string>();
  const walk = (name: string, path: string[]): string[] | undefined => {
    if (path.includes(name)) return [...path.slice(path.indexOf(name)), name];
    if (done.has(name)) return undefined;
    for (const other of next(name)) {
      const found = walk(other, [...path, name]);
      if (found) return found;
    }
    done.add(name);
    return undefined;
  };
  for (const name of from) {
    const found = walk(name, []);
    if (found) return found;
  }
  return undefined;
}

test('the cycle finder finds a cycle and accepts a tree', () => {
  const graph = (edges: Record<string, string[]>) => cycle(Object.keys(edges), name => edges[name] ?? []);
  assert.deepEqual(graph({a: ['b'], b: ['c'], c: ['b']}), ['b', 'c', 'b']);
  assert.equal(graph({a: ['b', 'c'], b: ['c'], c: []}), undefined);
});

test('the six parts of the store do not depend on each other in a circle', () => {
  // Among the six, a type counts too; through any other module, what is loaded when the program runs.
  assert.equal(cycle(PARTS, name => imports(name, true).filter(other => PARTS.includes(other))), undefined);
  assert.equal(cycle(PARTS, name => imports(name, false)), undefined);
  assert.deepEqual(imports('store', true).filter(name => PARTS.includes(name)).sort(),
    PARTS.filter(name => name !== 'store').sort());
});

test('store.ts still gives every name that was imported from it', async () => {
  assert.deepEqual(Object.keys(await import('../src/store.ts')).sort(), [
    'BUSY_TIMEOUT_MS', 'CortexError', 'MAX_BUNDLE_BYTES', 'MAX_DESPITE', 'READ_BUSY_TIMEOUT_MS', 'SimilarExists',
    'Store', 'WithdrawnBefore', 'backupWarning', 'bounded', 'checkInput', 'despiteFrom', 'integer', 'loose',
    'object', 'observeFields', 'revokeFields', 'scopeFrom', 'timestamp']);
});

test('reader(scope) gives what reads.ts publishes, under the rules of every command', async t => {
  const {Store} = await import('../src/store.ts');
  const {READS} = await import('../src/reads.ts');
  const store = new Store(':memory:');
  t.after(() => store.close());
  store.execute(scope, 'observe', note('a', 'synthetic marker'));
  store.execute({...scope, namespace: 'two'}, 'observe', note('b', 'synthetic marker'));
  const reader = store.reader(scope);
  assert.deepEqual(Object.keys(reader).sort(), Object.keys(READS).sort());
  for (const operation of ['search', 'find'] as const) {
    const input = {query: 'marker', limit: 5};
    const answer = reader[operation](input) as {hits: unknown[]};
    assert.equal(answer.hits.length, 1);
    assert.deepEqual(answer, store.execute(scope, operation, input));
    assert.throws(() => reader[operation]({...input, namespace: 'two'}), {code: 'UNAUTHORIZED'});
    assert.throws(() => reader[operation](null), {code: 'INVALID_INPUT'});
  }
});

// SC-026: an episode is not knowledge. Only its own command and that of the lessons (SC-004 A1) reach the file, and only when
// one of them, or the tidy tray, from the terminal or from a server launched with --tidy, is run.
test('no read of notes, no start-up and no MCP module reaches the episode store', () => {
  const sources = readdirSync(SRC, {recursive: true, encoding: 'utf8'}).filter(file => file.endsWith('.ts'));
  const naming = (module: string) => sources.filter(file => file !== `${module}.ts` &&
    new RegExp(`['"/]${module}\\.ts['"]`).test(readFileSync(join(SRC, file), 'utf8'))).sort();
  assert.deepEqual(naming('episode_store'), ['episodes_cli.ts', 'lessons.ts']);
  assert.deepEqual(naming('lessons'), ['lessons_cli.ts', 'mcp.ts', 'tidy_cli.ts']);
  assert.deepEqual(naming('lessons_cli'), ['cli.ts']);
  // Nothing that is loaded with a module reaches it either, however many steps away.
  const reached = (name: string, seen = new Set<string>()): Set<string> => {
    for (const other of imports(name, false)) if (!seen.has(other)) reached(other, seen.add(other));
    return seen;
  };
  for (const file of sources.filter(file => !['episodes_cli.ts', 'lessons.ts', 'lessons_cli.ts'].includes(file))) {
    assert.ok(!reached(file.replace(/\.ts$/, '')).has('episode_store'), file);
  }
  assert.deepEqual(naming('episodes_cli'), ['cli.ts']);
  // Loaded only by `cortex episodes`: no static import of it.
  assert.ok(!imports('cli', true).includes('episodes_cli'));
  assert.ok(!imports('cli', true).includes('lessons_cli') && !imports('tidy_cli', true).includes('lessons') && !imports('mcp', true).includes('lessons'));
  assert.match(readFileSync(join(SRC, 'cli.ts'), 'utf8'), /args\[0\] === 'episodes'\) return \(await import\('\.\/episodes_cli\.ts'\)\)/);
});

// A copy of src/ with one line added at the head of a list. store.ts is never among the edited files.
async function extended(t: TestContext, file: 'reads' | 'open' | 'schema', list: string, line: string) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-boundaries-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const src = join(dir, 'src');
  cpSync(SRC, src, {recursive: true});
  const path = join(src, `${file}.ts`);
  const source = readFileSync(path, 'utf8');
  assert.equal(source.split(list).length, 2, `${file}.ts does not hold exactly one ${JSON.stringify(list)}`);
  writeFileSync(path, source.replace(list, () => `${list}\n  ${line}`));
  const {Store} = await import(pathToFileURL(join(src, 'store.ts')).href);
  return {Store, database: join(dir, 'store.db')};
}

test('a new read is added in reads.ts alone', async t => {
  const {Store, database} = await extended(t, 'reads', 'export const READS = {',
    "count: ({db, namespace}: ReadContext) => db.prepare('SELECT count(*) AS n FROM records WHERE namespace=?').get(namespace)!.n,");
  const store = new Store(database);
  t.after(() => store.close());
  store.execute(scope, 'observe', note('a', 'synthetic marker'));
  assert.equal(store.reader(scope).count({}), 1);
  assert.equal(store.reader({...scope, namespace: 'two'}).count({}), 0);
  assert.throws(() => store.reader(scope).count({namespace: 'two'}), {code: 'UNAUTHORIZED'});
});

test('a new table is added in schema.ts alone, also for a database made before it', async t => {
  const {Store, database} = await extended(t, 'schema', 'export const TABLES = [',
    "'CREATE TABLE IF NOT EXISTS synthetic_table (id TEXT PRIMARY KEY) STRICT;',");
  const before = await import('../src/store.ts');
  new before.Store(database).close();
  const held = () => {
    const db = new DatabaseSync(database, {readOnly: true});
    try { return db.prepare("SELECT 1 FROM sqlite_schema WHERE name='synthetic_table'").get() !== undefined; } finally { db.close(); }
  };
  assert.equal(held(), false);
  new Store(database).close();
  assert.equal(held(), true);
});

for (const list of ['BEFORE_OPEN', 'AFTER_OPEN']) {
  test(`a new check is added in open.ts alone (${list})`, async t => {
    const {Store, database} = await extended(t, 'open', `export const ${list} = [`,
      "() => { throw new CortexError('UNAVAILABLE', 'SYNTHETIC_CHECK'); },");
    for (const readOnly of [false, true]) {
      assert.throws(() => new Store(database, readOnly), {code: 'UNAVAILABLE', detail: 'SYNTHETIC_CHECK'});
    }
    // The refused open keeps no restore lock: the next one is refused by the check again, at once.
    assert.throws(() => new Store(database, false, undefined, undefined, {exclusive: true}), {detail: 'SYNTHETIC_CHECK'});
    assert.throws(() => new Store(database, false, undefined, undefined, {exclusive: true}), {detail: 'SYNTHETIC_CHECK'});
  });
}

// SC-022: one file reaches a model. `reaches` finds what starts a program or opens a connection, however it is loaded.
const reaches = (source: string) => /(?:\bfrom|\bimport|\brequire|\bgetBuiltinModule)\s*\(?\s*['"`](?:node:)?(?:child_process|cluster|worker_threads|https?|http2|net|tls|dgram|dns)(?:\/\w+)?['"`]|\bfetch\s*\(|\b(?:WebSocket|EventSource|XMLHttpRequest)\b/.test(source);
const sources = () => readdirSync(SRC, {recursive: true, encoding: 'utf8'}).filter(name => /\.(ts|js|mjs)$/.test(name));
// Every local module that a file loads, also when it is loaded only on demand, and what those load. Types load nothing.
function loads(name: string, onDemand: boolean, done = new Set<string>()): Set<string> {
  const source = readFileSync(join(SRC, name), 'utf8');
  const found = [...source.matchAll(/^(?:import|export)\s+(?!type\s)(?:[^;]*?from\s+)?'\.\/([\w/]+\.ts)';/gm),
    ...onDemand ? source.matchAll(/\bimport\(\s*['"`]\.\/([\w/]+\.ts)['"`]/g) : []];
  for (const [, other] of found) {
    if (done.has(other)) continue;
    done.add(other);
    loads(other, onDemand, done);
  }
  return done;
}

test('SC-022: only model_client.ts starts a program or opens a connection; the phone page, which serves itself, and the form, which runs Cortex, are the exceptions', () => {
  assert.deepEqual(sources().filter(name => reaches(readFileSync(join(SRC, name), 'utf8'))).sort(),
    ['mcp_form.ts', 'model_client.ts', 'phone.ts', 'phone_page/app.js']);
  // SC-008 annex A2: the form runs the commands of this package with this very Node, and nothing else.
  const form = readFileSync(join(SRC, 'mcp_form.ts'), 'utf8');
  assert.deepEqual(form.match(/\bexecFile\([^{]*/g), ['execFile(process.execPath, [...FLAGS, ...args], ']);
  assert.deepEqual([...form.matchAll(/^import .* from '(node:[\w/]+)';$/gm)].map(found => found[1]), ['node:child_process', 'node:path', 'node:url']);
  for (const line of ["import { spawn } from 'node:child_process';", "import { get } from 'https';", "await import('node:net')",
    "require('child_process')", "process.getBuiltinModule('node:http')", 'await fetch(url)']) assert.ok(reaches(line), line);
});

test('SC-022: nothing that opens, finds, saves, withdraws or serves by MCP loads what reaches a model', () => {
  assert.deepEqual(sources().filter(name => /['"`]\.\/model_client\.ts['"`]/.test(readFileSync(join(SRC, name), 'utf8'))), ['model_exam.ts']);
  // SC-023: tidy_model.ts asks the model about notes, and only `cortex ordenar buscar --con-modelo` loads it. mcp_tidy_apply.ts
  // is that command too, in a process of its own: the server names the file and does not load it.
  const apart = ['model_client.ts', 'model_exam.ts', 'model_cli.ts', 'tidy_model.ts', 'perceive.ts', 'perceive_cli.ts'];
  // SC-030: perceive.ts asks the model about the sentences of a file, and only `cortex perceive` loads it.
  // The command of the criteria (SC-029) writes with the words of tidy_cli.ts, and the server runs it as a program too.
  const whenAsked = ['cli.ts', 'tidy_cli.ts', 'mcp_tidy_apply.ts', 'criteria_cli.ts', 'criteria_form.ts', 'lessons_cli.ts'];
  for (const name of sources().filter(name => name.endsWith('.ts') && !apart.includes(name))) {
    // cli.ts loads the command only when it is asked for, and tidy_cli.ts the model only with its option.
    const loaded = loads(name, !whenAsked.includes(name));
    assert.deepEqual(apart.filter(other => loaded.has(other)), [], name);
  }
  assert.ok(loads('cli.ts', true).has('model_client.ts'));
  for (const name of ['tidy_cli.ts', 'criteria_cli.ts']) assert.ok(!loads('mcp.ts', true).has(name), name);
  assert.deepEqual(sources().filter(name => /['"`]\.\/tidy_model\.ts['"`]/.test(readFileSync(join(SRC, name), 'utf8'))), ['tidy_cli.ts']);
  assert.deepEqual(sources().filter(name => /['"`]\.\/tidy_cli\.ts['"`]/.test(readFileSync(join(SRC, name), 'utf8'))).sort(), ['cli.ts', 'criteria_cli.ts', 'lessons_cli.ts', 'mcp_tidy_apply.ts']);
});

test('SC-022: what reaches a model cannot write in the memory: it loads nothing that opens it', () => {
  assert.deepEqual([...loads('model_client.ts', true)].sort(), ['egress_config.ts', 'errors.ts', 'runtime.ts']);
  const source = readFileSync(join(SRC, 'model_client.ts'), 'utf8');
  assert.deepEqual([...source.matchAll(/^import (?!type )(.*?) from '(node:[\w/]+)';$/gm)].map(found => found[2]).sort(),
    ['node:child_process', 'node:crypto', 'node:fs', 'node:http', 'node:https', 'node:os', 'node:path']);
  // Of the files, only the empty folder where the program runs.
  assert.match(source, /^import \{ mkdtempSync, rmSync \} from 'node:fs';$/m);
  assert.doesNotMatch(source, /sqlite|shell:\s*true|\bexec(File)?(Sync)?\(/);
});

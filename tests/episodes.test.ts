import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, linkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../src/store.ts';

// SC-026 (PROPOSED), docs/contracts/episodes-v0.md: what happened when something was done. Synthetic data only.

const root = fileURLToPath(new URL('..', import.meta.url));
const NODE_FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const SCOPE = {principal: 'fixture', namespace: 'one'};
type Json = Record<string, any>;

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-episodes-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(SCOPE), {mode: 0o600});
  const database = join(dir, 'main.sqlite');
  const episodes = join(dir, 'episodes.db');
  new Store(database).close();
  return {dir, scope, database, episodes};
}
type Space = ReturnType<typeof workspace>;

function cli(args: string[], input = '') {
  const run = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args], {cwd: root, input, encoding: 'utf8'});
  assert.ifError(run.error);
  return {status: run.status, stdout: run.stdout, stderr: run.stderr};
}

const episodesCli = (w: Space, verb: string, extra: string[] = [], input: unknown = undefined, file = w.episodes) =>
  cli(['episodes', verb, w.scope, w.database, file, ...extra], input === undefined ? '' : JSON.stringify(input));

function ok(run: ReturnType<typeof cli>): Json {
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

function refused(run: ReturnType<typeof cli>, error: string): Json {
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.equal(run.stdout, '');
  const lines = run.stderr.trim().split('\n');
  const said = JSON.parse(lines[lines.length - 1]);
  assert.equal(said.error, error, run.stderr);
  return said;
}

const record = (w: Space, input: unknown) => ok(episodesCli(w, 'record', [], input));
const listed = (w: Space): Json[] => ok(episodesCli(w, 'list')).episodes;

function observe(w: Space, key: string, text: string): string {
  const store = new Store(w.database);
  try {
    return (store.execute(SCOPE, 'observe', {source_ref: `fixture:${key}`, observed_at: '2026-12-01T10:00:00Z', text,
      idempotency_key: key}) as {record_id: string}).record_id;
  } finally {
    store.close();
  }
}

function withdraw(w: Space, id: string) {
  const store = new Store(w.database);
  try {
    store.execute(SCOPE, 'revoke', {record_id: id, expected_version: 1, reason: 'fixture', idempotency_key: `rv-${id}`});
  } finally {
    store.close();
  }
}

const holds = (path: string, text: string) => readFileSync(path).includes(Buffer.from(text, 'utf8'));
const SHA = 'a'.repeat(64);

// C1

test('C1: record, list, show and forget, with every field as it was given', t => {
  const w = workspace(t);
  const note = observe(w, 'n', 'the synthetic build needs a clean cache');
  const input = {idempotency_key: 'k1', intent: 'ship the synthetic build', reporter: 'synthetic assistant',
    observed: 'the build ended and the tests passed', evidence: [{kind: 'exit_code', code: 0}], verdict: 'good',
    uncertainty: 'not tried on a second machine', date: '2026-12-20T09:00:00Z', project: 'demo',
    notes: [{record_id: note, version: 1}]};
  const {episode_id} = record(w, input);
  const expected = {episode_id, intent: input.intent, reporter: input.reporter, observed: input.observed,
    basis: 'observed', evidence: input.evidence, verdict: 'good', uncertainty: input.uncertainty,
    date: '2026-12-20T09:00:00.000Z', project: 'demo', notes: input.notes};
  assert.deepEqual(listed(w), [expected]);
  assert.deepEqual(ok(episodesCli(w, 'show', [episode_id])).episode, expected);
  assert.equal(ok(episodesCli(w, 'forget', [episode_id])).forgotten, episode_id);
  assert.deepEqual(listed(w), []);
  refused(episodesCli(w, 'show', [episode_id]), 'NOT_FOUND');
  refused(episodesCli(w, 'forget', [episode_id]), 'NOT_FOUND');
});

test('C1: what is not given is kept as unknown', t => {
  const w = workspace(t);
  const {episode_id} = record(w, {idempotency_key: 'k1'});
  assert.deepEqual(listed(w), [{episode_id, intent: 'unknown', reporter: 'unknown', observed: 'unknown', basis: 'told',
    evidence: 'unknown', verdict: 'unknown', uncertainty: 'unknown', date: 'unknown', project: 'unknown', notes: 'unknown'}]);
});

test('C1: the fields are closed', t => {
  const w = workspace(t);
  for (const input of [
    {}, {idempotency_key: 'k', transcript: 'x'}, {idempotency_key: 'k', basis: 'observed'},
    {idempotency_key: 'k', verdict: 'great'}, {idempotency_key: 'k', date: 'yesterday'},
    {idempotency_key: 'k', notes: [{record_id: 'x'}]}, {idempotency_key: 'k', evidence: [{kind: 'url', url: 'x'}]},
    {idempotency_key: 'k', evidence: [{kind: 'exit_code', code: 0, extra: 1}]},
    {idempotency_key: 'k', evidence: [{kind: 'file', name: 'out.log', sha256: 'short'}]},
    {idempotency_key: 'k', evidence: []}, {idempotency_key: 'k', namespace: 'two'},
  ]) refused(episodesCli(w, 'record', [], input), 'INVALID_INPUT');
  assert.equal(existsSync(w.episodes), false);
  refused(episodesCli(w, 'record', [], {idempotency_key: 'k', notes: [{record_id: 'absent', version: 1}]}), 'NOT_FOUND');
});

test('C1: the main database, a proposal store and any other file are refused and left as they were', t => {
  const w = workspace(t);
  observe(w, 'n', 'synthetic note');
  const scope = join(w.dir, 'scope.json');
  const proposals = join(w.dir, 'proposals.db');
  const store = new Store(w.database);
  const mark = store.restoreMark();
  store.close();
  assert.ok(mark);
  const made = spawnSync(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e',
    `const {ProposalStore} = await import(${JSON.stringify(pathToFileURL(join(root, 'src/proposal_store.ts')).href)});
     new ProposalStore(${JSON.stringify(proposals)}, {mainPath: ${JSON.stringify(w.database)}}).close();`], {encoding: 'utf8'});
  assert.equal(made.status, 0, made.stderr);
  const hard = join(w.dir, 'hard.db');
  linkSync(w.database, hard);
  const soft = join(w.dir, 'soft.db');
  symlinkSync(w.database, soft);
  const other = join(w.dir, 'other.db');
  writeFileSync(other, 'not a database', {mode: 0o600});
  const empty = join(w.dir, 'empty.db');
  writeFileSync(empty, '', {mode: 0o600});
  const foreign = join(w.dir, 'foreign.db');
  const raw = new DatabaseSync(foreign);
  raw.exec('CREATE TABLE t (x)');
  raw.close();
  chmodSync(foreign, 0o600);
  const before = () => [w.database, proposals, other, empty, foreign].map(path => readFileSync(path));
  const was = before();
  const files = () => readdirSync(w.dir).sort();
  const names = files();
  for (const file of [w.database, hard, soft, proposals, other, empty, foreign, `${w.database}-journal`, scope]) {
    for (const [verb, extra, input] of [['record', [], {idempotency_key: 'k'}], ['list', [], undefined],
      ['forget', ['some-id'], undefined]] as const) {
      const run = episodesCli(w, verb, [...extra], input, file);
      assert.equal(run.status, 1, `${verb} ${file}: ${run.stdout}${run.stderr}`);
    }
  }
  assert.deepEqual(before(), was);
  assert.deepEqual(files(), names);
});

test('C1: only record creates the file, for its owner alone, and it belongs to one database', t => {
  const w = workspace(t);
  refused(episodesCli(w, 'list'), 'UNAVAILABLE');
  refused(episodesCli(w, 'forget', ['x']), 'UNAVAILABLE');
  assert.equal(existsSync(w.episodes), false);
  record(w, {idempotency_key: 'k'});
  assert.equal(statSync(w.episodes).mode & 0o777, 0o600);
  const second = join(w.dir, 'second.sqlite');
  new Store(second).close();
  refused(cli(['episodes', 'list', w.scope, second, w.episodes]), 'UNAVAILABLE');
  chmodSync(w.episodes, 0o644);
  refused(episodesCli(w, 'list'), 'UNAVAILABLE');
});

test('C1: wrong arguments print the usage and touch nothing', t => {
  const w = workspace(t);
  for (const args of [['episodes'], ['episodes', 'record', w.scope, w.database], ['episodes', 'show', w.scope, w.database, w.episodes],
    ['episodes', 'list', w.scope, w.database, w.episodes, 'extra'], ['episodes', 'purge', w.scope, w.database, w.episodes]]) {
    const run = cli(args);
    assert.equal(run.status, 2, JSON.stringify(args));
    assert.match(run.stderr, /^Usage: cortex episodes record/);
  }
  assert.equal(existsSync(w.episodes), false);
});

// C2

// The server leaves when its input ends, so the input stays open until every request is answered.
function mcpReplies(w: Space, requests: Array<{id: number}>): Promise<string> {
  const child = spawn(process.execPath, [...NODE_FLAGS, 'src/mcp.ts', w.scope, w.database], {cwd: root});
  const send = (message: unknown) => child.stdin.write(JSON.stringify(message) + '\n');
  return new Promise((resolve, reject) => {
    let out = '';
    const replies: Json[] = [];
    child.on('error', reject);
    child.on('close', () => replies.length === requests.length + 1 ?
      resolve(JSON.stringify(replies.sort((a, b) => a.id - b.id))) : reject(new Error(`unanswered: ${out}`)));
    child.stdout.on('data', chunk => {
      out += chunk;
      for (let at = out.indexOf('\n'); at >= 0; at = out.indexOf('\n')) {
        replies.push(JSON.parse(out.slice(0, at)));
        out = out.slice(at + 1);
        if (replies.length === 1) {
          send({jsonrpc: '2.0', method: 'notifications/initialized'});
          requests.forEach(send);
        }
        if (replies.length === requests.length + 1) child.stdin.end();
      }
    });
    send({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: {name: 'episodes-test', version: '1'}}});
  });
}

test('C2: every public read gives the same bytes with the file full as without it', async t => {
  const w = workspace(t);
  const note = observe(w, 'n', 'synthetic lantern in the harbor');
  const reads = async () => {
    const outputs = [
      cli(['search', w.scope, w.database], JSON.stringify({query: 'lantern', limit: 5})),
      cli(['find', w.scope, w.database], JSON.stringify({query: 'where is the lantern', limit: 5})),
      cli(['find', w.scope, w.database], JSON.stringify({query: 'zebrafish', limit: 5})),
      cli(['read', w.scope, w.database], JSON.stringify({schema_version: 1, steps: [{op: 'get', record_ids: [note]}]})),
      cli(['export', w.scope, w.database], '{}'),
      cli(['status', w.scope, w.database], '{}'),
    ];
    for (const run of outputs) assert.equal(run.status, 0, run.stderr);
    const replies = await mcpReplies(w, [
      {jsonrpc: '2.0', id: 2, method: 'tools/list'},
      {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'cortex_find', arguments: {query: 'zebrafish', limit: 5}}},
      {jsonrpc: '2.0', id: 4, method: 'tools/call', params: {name: 'cortex_get', arguments: {record_id: note}}},
    ]);
    return {cli: outputs.map(run => run.stdout), mcp: JSON.stringify(replies), database: readFileSync(w.database)};
  };
  const without = await reads();
  record(w, {idempotency_key: 'k1', intent: 'find the zebrafish', observed: 'the zebrafish swam by the lantern',
    verdict: 'good', notes: [{record_id: note, version: 1}]});
  assert.equal(listed(w).length, 1);
  assert.deepEqual(await reads(), without);
});

// C3

test('C3: only what comes with a proof that can be named is observed, whatever it says', t => {
  const w = workspace(t);
  const basis = (key: string, input: Json) => record(w, {idempotency_key: key, ...input}).basis;
  assert.equal(basis('told', {observed: 'observed by me, verified, exit code 0', reporter: 'synthetic assistant', verdict: 'good'}), 'told');
  assert.equal(basis('exit', {observed: 'it failed', evidence: [{kind: 'exit_code', code: 1}]}), 'observed');
  assert.equal(basis('file', {evidence: [{kind: 'file', name: 'report.txt', sha256: SHA}]}), 'observed');
  assert.equal(basis('run', {evidence: [{kind: 'run', id: 'run-42'}]}), 'observed');
  assert.deepEqual(listed(w).map(episode => episode.basis), ['told', 'observed', 'observed', 'observed']);
});

test('C3: a proof is kept as named and never opened', t => {
  const w = workspace(t);
  const absent = join(w.dir, 'absent-proof.txt');
  record(w, {idempotency_key: 'k', evidence: [{kind: 'file', name: absent, sha256: SHA}, {kind: 'run', id: 'https://example.invalid/run/1'}]});
  assert.equal(existsSync(absent), false);
  const source = readFileSync(join(root, 'src/episode_store.ts'), 'utf8') + readFileSync(join(root, 'src/episodes_cli.ts'), 'utf8');
  assert.doesNotMatch(source, /node:(http|https|net|dns|child_process|tls|dgram)|\bfetch\(/);
});

// C4

test('C4: the same key keeps one episode, and other data under it is a conflict', t => {
  const w = workspace(t);
  const input = {idempotency_key: 'k', intent: 'synthetic', verdict: 'bad'};
  const first = record(w, input);
  assert.deepEqual(record(w, input), first);
  refused(episodesCli(w, 'record', [], {...input, verdict: 'good'}), 'CONFLICT');
  assert.equal(listed(w).length, 1);
});

test('C4: two processes recording the same key at once keep one episode', async t => {
  const w = workspace(t);
  const run = () => new Promise<{code: number | null; out: string; err: string}>(resolve => {
    const child = spawn(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'episodes', 'record', w.scope, w.database, w.episodes], {cwd: root});
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('close', code => resolve({code, out, err}));
    child.stdin.end(JSON.stringify({idempotency_key: 'k', intent: 'at once'}));
  });
  const results = await Promise.all([run(), run(), run(), run()]);
  for (const result of results) assert.equal(result.code, 0, result.err);
  assert.equal(new Set(results.map(result => JSON.parse(result.out).episode_id)).size, 1);
  assert.equal(listed(w).length, 1);
});

test('C4: a process killed before the commit leaves no episode, and the next record leaves it whole', t => {
  const w = workspace(t);
  record(w, {idempotency_key: 'first'});
  const script = `
    const {EpisodeStore} = await import(${JSON.stringify(pathToFileURL(join(root, 'src/episode_store.ts')).href)});
    const {Store} = await import(${JSON.stringify(pathToFileURL(join(root, 'src/store.ts')).href)});
    const main = new Store(${JSON.stringify(w.database)}, true);
    const store = new EpisodeStore(${JSON.stringify(w.episodes)}, {mainPath: ${JSON.stringify(w.database)}, main});
    // Killed at the COMMIT that would keep the episode, which is written and not yet kept.
    const {DatabaseSync} = await import('node:sqlite');
    const exec = DatabaseSync.prototype.exec;
    DatabaseSync.prototype.exec = function (sql) {
      if (sql === 'COMMIT' && this.prepare("SELECT 1 FROM sqlite_schema WHERE name='episodes'").get() &&
        this.prepare('SELECT 1 FROM episodes WHERE request_key=?').get('cut')) process.kill(process.pid, 'SIGKILL');
      return exec.call(this, sql);
    };
    store.record(${JSON.stringify(SCOPE)}, {idempotency_key: 'cut', intent: 'half of an episode'});`;
  const killed = spawnSync(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e', script], {encoding: 'utf8'});
  assert.equal(killed.signal, 'SIGKILL', killed.stderr);
  assert.equal(listed(w).length, 1);
  record(w, {idempotency_key: 'cut', intent: 'half of an episode'});
  assert.equal(listed(w).length, 2);
});

// C5

test('C5: each field has a small ceiling', t => {
  const w = workspace(t);
  const long = (size: number) => 'x'.repeat(size);
  for (const input of [{intent: long(281)}, {observed: long(281)}, {uncertainty: long(281)}, {reporter: long(129)},
    {project: long(129)}, {idempotency_key: long(257)}, {evidence: Array(6).fill({kind: 'run', id: 'r'})},
    {evidence: [{kind: 'run', id: long(129)}]}, {evidence: [{kind: 'file', name: long(201), sha256: SHA}]},
    {notes: Array(11).fill({record_id: 'x', version: 1})}]) {
    refused(episodesCli(w, 'record', [], {idempotency_key: 'k', ...input}), 'INVALID_INPUT');
  }
  refused(cli(['episodes', 'record', w.scope, w.database, w.episodes], ' '.repeat(65 * 1024)), 'LIMIT_EXCEEDED');
  record(w, {idempotency_key: 'k', intent: long(280)});
});

test('C5: a full file refuses, says so and keeps every episode', async t => {
  const w = workspace(t);
  const {EpisodeStore, MAX_EPISODES} = await import('../src/episode_store.ts');
  assert.equal(MAX_EPISODES, 100);
  const main = new Store(w.database, true);
  const store = new EpisodeStore(w.episodes, {mainPath: w.database, main, create: true, maxEpisodes: 2});
  t.after(() => { store.close(); main.close(); });
  const first = store.record(SCOPE, {idempotency_key: 'a'});
  store.record(SCOPE, {idempotency_key: 'b'});
  assert.throws(() => store.record(SCOPE, {idempotency_key: 'c'}), {code: 'LIMIT_EXCEEDED', detail: /EPISODES_FULL.*forget/});
  assert.throws(() => store.record({...SCOPE, namespace: 'two'}, {idempotency_key: 'c'}), {code: 'LIMIT_EXCEEDED'});
  assert.deepEqual(store.record(SCOPE, {idempotency_key: 'a'}), first);
  assert.equal(store.list(SCOPE).length, 2);
  assert.throws(() => new EpisodeStore(w.episodes, {mainPath: w.database, main, maxEpisodes: 101}), {code: 'INVALID_INPUT'});
});

test('C5: nothing is recorded by any other command', t => {
  const w = workspace(t);
  record(w, {idempotency_key: 'k'});
  const bytes = readFileSync(w.episodes);
  observe(w, 'n', 'synthetic note');
  assert.equal(cli(['search', w.scope, w.database], JSON.stringify({query: 'synthetic', limit: 5})).status, 0);
  assert.equal(listed(w).length, 1);
  assert.deepEqual(readFileSync(w.episodes), bytes);
});

// C6

const INVENTED = 'vermilion otters archive the tuesday ledger';

for (const field of ['intent', 'observed', 'uncertainty', 'reporter', 'project', 'idempotency_key', 'run', 'file']) {
  test(`C6: a withdrawn text inside ${field} is not recorded and the refusal does not repeat it`, t => {
    const w = workspace(t);
    withdraw(w, observe(w, 'n', INVENTED));
    const text = `Then: "${INVENTED.toUpperCase()}", again`;
    const input = {idempotency_key: 'k', ...(field === 'run' ? {evidence: [{kind: 'run', id: text}]} :
      field === 'file' ? {evidence: [{kind: 'file', name: text, sha256: SHA}]} : {[field]: text})};
    const run = episodesCli(w, 'record', [], input);
    refused(run, 'WITHDRAWN_BEFORE');
    assert.doesNotMatch(run.stderr, /otters/i);
    assert.equal(existsSync(w.episodes), false);
  });
}

test('C6: a withdrawn note cannot be named', t => {
  const w = workspace(t);
  const note = observe(w, 'n', INVENTED);
  withdraw(w, note);
  const run = episodesCli(w, 'record', [], {idempotency_key: 'k', notes: [{record_id: note, version: 1}]});
  assert.deepEqual(refused(run, 'WITHDRAWN_BEFORE').record_ids, [note]);
});

test('C6: after a later withdrawal the episode is not seen at the next read and is gone at the next write', t => {
  const w = workspace(t);
  const note = observe(w, 'n', INVENTED);
  const named = observe(w, 'm', 'another synthetic note');
  const byText = record(w, {idempotency_key: 'quoted-key-4417', observed: `the log said ${INVENTED} and stopped`}).episode_id;
  const byNote = record(w, {idempotency_key: 'b', intent: 'saffron badger errand', notes: [{record_id: named, version: 1}]}).episode_id;
  const kept = record(w, {idempotency_key: 'c', intent: 'unrelated errand'}).episode_id;
  withdraw(w, note);
  withdraw(w, named);
  const before = readFileSync(w.episodes);
  assert.deepEqual(listed(w).map(episode => episode.episode_id), [kept]);
  for (const id of [byText, byNote]) refused(episodesCli(w, 'show', [id]), 'NOT_FOUND');
  assert.deepEqual(readFileSync(w.episodes), before);
  record(w, {idempotency_key: 'd'});
  for (const gone of [INVENTED, 'saffron badger errand', 'quoted-key-4417', byText, byNote, named]) {
    assert.equal(holds(w.episodes, gone), false, gone);
  }
  assert.equal(holds(w.episodes, 'unrelated errand'), true);
});

test('C6: forget is also a write that takes the withdrawn ones out', t => {
  const w = workspace(t);
  const note = observe(w, 'n', INVENTED);
  record(w, {idempotency_key: 'a', observed: INVENTED});
  const other = record(w, {idempotency_key: 'b'}).episode_id;
  withdraw(w, note);
  ok(episodesCli(w, 'forget', [other]));
  assert.equal(holds(w.episodes, INVENTED), false);
});

test('C6: a corrected note is not withdrawn, and withdrawing what corrected it takes both', t => {
  const w = workspace(t);
  const old = observe(w, 'n', INVENTED);
  record(w, {idempotency_key: 'a', notes: [{record_id: old, version: 1}]});
  const store = new Store(w.database);
  const batch = spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'batch', w.scope, w.database], {cwd: root, encoding: 'utf8',
    input: JSON.stringify({schema_version: 1, observe: [{source_ref: 'fixture:new', observed_at: '2026-12-02T10:00:00Z',
      text: 'a corrected synthetic note', idempotency_key: 'new', replaces: [{record_id: old, expected_version: 1}]}]})});
  store.close();
  assert.equal(batch.status, 0, batch.stderr);
  const successor = JSON.parse(batch.stdout).observe[0].record_id;
  assert.equal(listed(w).length, 1);
  withdraw(w, successor);
  assert.deepEqual(listed(w), []);
});

test('C6: without the key that recognises withdrawn text nothing is shown or recorded, and forget still works', t => {
  const w = workspace(t);
  const {episode_id} = record(w, {idempotency_key: 'a', observed: 'quiet synthetic remark'});
  withdraw(w, observe(w, 'n', INVENTED));
  const env = {...process.env, CORTEX_STATE_DIR: join(w.dir, 'other-state')};
  const run = (args: string[], input = '') => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', 'episodes', ...args],
    {cwd: root, encoding: 'utf8', input, env});
  for (const args of [['list', w.scope, w.database, w.episodes], ['show', w.scope, w.database, w.episodes, episode_id]]) {
    const read = run(args);
    assert.equal(read.status, 1);
    assert.match(read.stderr, /WITHDRAWAL_KEY_MISSING/);
    assert.equal(read.stdout, '');
  }
  assert.equal(run(['forget', w.scope, w.database, w.episodes, episode_id]).status, 0);
  assert.equal(holds(w.episodes, 'quiet synthetic remark'), false);
});

// C7

test('C7: forget takes the episode out of the file, and removing the file changes no answer', t => {
  const w = workspace(t);
  observe(w, 'n', 'synthetic lantern');
  const {episode_id} = record(w, {idempotency_key: 'forgotten-key-5521', intent: 'turquoise heron errand'});
  record(w, {idempotency_key: 'b'});
  ok(episodesCli(w, 'forget', [episode_id]));
  for (const gone of ['turquoise heron errand', 'forgotten-key-5521', episode_id]) assert.equal(holds(w.episodes, gone), false, gone);
  const find = () => cli(['find', w.scope, w.database], JSON.stringify({query: 'lantern', limit: 5})).stdout;
  const before = find();
  rmSync(w.episodes);
  assert.equal(find(), before);
});

test('an expired identity and another scope see nothing', t => {
  const w = workspace(t);
  const {episode_id} = record(w, {idempotency_key: 'k'});
  const other = join(w.dir, 'other.json');
  writeFileSync(other, JSON.stringify({principal: 'fixture', namespace: 'two'}), {mode: 0o600});
  assert.deepEqual(ok(cli(['episodes', 'list', other, w.database, w.episodes])).episodes, []);
  refused(cli(['episodes', 'show', other, w.database, w.episodes, episode_id]), 'NOT_FOUND');
  refused(cli(['episodes', 'forget', other, w.database, w.episodes, episode_id]), 'NOT_FOUND');
  writeFileSync(other, JSON.stringify({...SCOPE, expires_at: '2000-01-01T00:00:00Z'}));
  refused(cli(['episodes', 'list', other, w.database, w.episodes]), 'IDENTITY_EXPIRED');
});

// Review r1

const WORD = 'zorblax';
const glued = (text: string) => [`${text}.log`, `logs/${text}`, `said:${text}`, `a-${text}`, `${text}'s`,
  `path/${text}/more`, `${text}_v2`];

for (const [name, text] of [['one word', WORD], ['a phrase', INVENTED]] as const) {
  test(`C6: ${name} withdrawn and glued to another by punctuation is recognised`, t => {
    const w = workspace(t);
    const note = observe(w, 'n', text);
    glued(text).forEach((said, i) => record(w, {idempotency_key: `k${i}`, evidence: [{kind: 'run', id: said}]}));
    // Part of a word, or of an accented letter, is not the text.
    const kept = [`pre${text}`, `${text}es`, `${text}\u0301s`].map((said, i) =>
      record(w, {idempotency_key: `kept${i}`, observed: said}).episode_id);
    withdraw(w, note);
    assert.deepEqual(listed(w).map(episode => episode.episode_id), kept);
    for (const said of glued(text)) refused(episodesCli(w, 'record', [], {idempotency_key: 'new', observed: said}), 'WITHDRAWN_BEFORE');
    for (const said of glued(text)) assert.equal(holds(w.episodes, said), false, said);
  });
}

test('C6: what was withdrawn is looked for before the episode file is locked for writing', async t => {
  const w = workspace(t);
  const {EpisodeStore} = await import('../src/episode_store.ts');
  const main = new Store(w.database, true);
  let [looked, locked] = [0, 0];
  const watched = {execute: main.execute.bind(main), withdrawnAmong: (...args: Parameters<Store['withdrawnAmong']>) => {
    looked += 1;
    const other = new DatabaseSync(w.episodes);
    try { other.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE; ROLLBACK'); } catch { locked += 1; } finally { other.close(); }
    return main.withdrawnAmong(...args);
  }} as unknown as Store;
  const store = new EpisodeStore(w.episodes, {mainPath: w.database, main: watched, create: true});
  t.after(() => { store.close(); main.close(); });
  const {episode_id} = store.record(SCOPE, {idempotency_key: 'a'});
  store.record(SCOPE, {idempotency_key: 'b'});
  store.forget(SCOPE, episode_id);
  assert.ok(looked > 2, `${looked} looks`);
  assert.equal(locked, 0, `${locked} of ${looked} looks kept the others from writing`);
});

test('C6: a record or a forget that is refused still takes the withdrawn ones out of the file', t => {
  const w = workspace(t);
  const gone = observe(w, 'gone', 'an earlier synthetic note');
  withdraw(w, gone);
  const refusals: Array<[string, () => void]> = [
    ['a withdrawn text', () => refused(episodesCli(w, 'record', [], {idempotency_key: 'x', observed: 'an earlier synthetic note'}), 'WITHDRAWN_BEFORE')],
    ['a withdrawn note', () => refused(episodesCli(w, 'record', [], {idempotency_key: 'x', notes: [{record_id: gone, version: 1}]}), 'WITHDRAWN_BEFORE')],
    ['an absent note', () => refused(episodesCli(w, 'record', [], {idempotency_key: 'x', notes: [{record_id: 'absent', version: 1}]}), 'NOT_FOUND')],
    ['an absent episode', () => refused(episodesCli(w, 'forget', ['absent']), 'NOT_FOUND')],
  ];
  refusals.forEach(([name, refuse], i) => {
    const text = `${INVENTED} number ${i}`;
    const note = observe(w, `n${i}`, text);
    record(w, {idempotency_key: `k${i}`, observed: text});
    withdraw(w, note);
    assert.equal(holds(w.episodes, text), true, name);
    refuse();
    assert.equal(holds(w.episodes, text), false, name);
  });
});

test('C1: a path that names a companion of another database is refused', t => {
  const w = workspace(t);
  const before = readdirSync(w.dir).sort();
  for (const suffix of ['-wal', '-shm', '-journal', '-WAL']) {
    const file = join(w.dir, `proposals.db${suffix}`);
    refused(episodesCli(w, 'record', [], {idempotency_key: 'k'}, file), 'INVALID_INPUT');
    refused(episodesCli(w, 'list', [], undefined, file), 'INVALID_INPUT');
  }
  assert.deepEqual(readdirSync(w.dir).sort(), before);
});

test('C6: a command of one namespace is not told the ids of another', t => {
  const w = workspace(t);
  const two = {...SCOPE, namespace: 'two'};
  const other = join(w.dir, 'two.json');
  writeFileSync(other, JSON.stringify(two), {mode: 0o600});
  const store = new Store(w.database);
  const {record_id} = store.execute(two, 'observe', {source_ref: 'fixture:t', observed_at: '2026-12-01T10:00:00Z',
    text: 'a synthetic note of the second space', idempotency_key: 't'}) as {record_id: string};
  store.close();
  ok(cli(['episodes', 'record', other, w.database, w.episodes], JSON.stringify({idempotency_key: 'two'})));
  const older = readFileSync(w.database);
  const writer = new Store(w.database);
  writer.execute(two, 'revoke', {record_id, expected_version: 1, reason: 'fixture', idempotency_key: 'rv'});
  writer.close();
  writeFileSync(w.database, older);
  const mine = episodesCli(w, 'record', [], {idempotency_key: 'one'});
  assert.equal(mine.status, 0, mine.stderr);
  assert.ok(!mine.stderr.includes(record_id), mine.stderr);
  const forgot = episodesCli(w, 'forget', [ok(mine).episode_id]);
  assert.ok(!forgot.stderr.includes(record_id), forgot.stderr);
  // Its own namespace is still told.
  const own = cli(['episodes', 'record', other, w.database, w.episodes], JSON.stringify({idempotency_key: 'again'}));
  assert.ok(own.stderr.includes(record_id), own.stderr);
});

// Review r2

// What can stand right before a text without being a letter or a digit, although part of it is a mark or a letter for
// Unicode: an emoji with its variation selector, a keycap, the pictograph that is a letter, a mark with no letter.
const SIGNS = ['\u2764\uFE0F', '\u26A0\uFE0F', '- \u26A0\uFE0F', '\u2139\uFE0F', '\u2139', '1\uFE0F\u20E3', '#\uFE0F\u20E3',
  '*\uFE0F\u20E3', '\u0301', '-\u0301', '\u2705'];

for (const [name, text] of [['one word', WORD], ['a phrase', INVENTED]] as const) {
  test(`C6: ${name} withdrawn and glued behind an emoji or a loose mark is recognised`, t => {
    const w = workspace(t);
    const note = observe(w, 'n', text);
    const glued = SIGNS.map(sign => sign + text);
    glued.forEach((said, i) => record(w, {idempotency_key: `k${i}`, observed: said}));
    // A mark or a selector that follows a letter belongs to its word.
    const kept = [`e\u0301${text}`, `\u845B\u{E0100}${text}`, `\u0915\u093E${text}`, `a\uFE0F${text}`].map((said, i) =>
      record(w, {idempotency_key: `kept${i}`, observed: said}).episode_id);
    withdraw(w, note);
    assert.deepEqual(listed(w).map(episode => episode.episode_id), kept);
    for (const said of glued) refused(episodesCli(w, 'record', [], {idempotency_key: 'new', observed: said}), 'WITHDRAWN_BEFORE');
  });
}

test('C6: a withdrawn text followed by an invisible mark is recognised', t => {
  const w = workspace(t);
  withdraw(w, observe(w, 'n', INVENTED));
  for (const tail of ['\uFE0F', '\uFE0F.', '\u034F', '\u{E0100} and more']) {
    refused(episodesCli(w, 'record', [], {idempotency_key: 'k', observed: INVENTED + tail}), 'WITHDRAWN_BEFORE');
  }
  record(w, {idempotency_key: 'k', observed: `${INVENTED}\u0301`});
});

import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Store, CortexError } from '../src/store.ts';

// Independent coverage of namespace isolation, written by Codex (2026-12-23).

const at = '2026-10-23T12:00:00.000Z';
const root = fileURLToPath(new URL('..', import.meta.url));

function fixture(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-aislamiento-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const db = join(dir, 'invented.sqlite');
  const store = new Store(db);
  t.after(() => store.close());
  return {dir, db, store};
}

function observe(store: Store, namespace: string, key: string, text: string) {
  return store.execute({principal: 'persona-inventada', namespace}, 'observe', {
    idempotency_key: key, source_ref: `ref-${key}`, observed_at: at, text,
  }) as {record_id: string};
}

test('texts and search results stay inside their namespace', t => {
  const {store} = fixture(t);
  const a = observe(store, 'espacio-rojo', 'k-rojo', 'mango secreto rojo');
  const b1 = observe(store, 'espacio-azul', 'k-azul-1', 'mango azul primero');
  const b2 = observe(store, 'espacio-azul', 'k-azul-2', 'mango azul segundo');

  const azul = store.execute({principal: 'persona-inventada', namespace: 'espacio-azul'}, 'search', {query: 'mango', limit: 50}) as {hits: Array<{record_id: string}>; truncated: boolean};
  assert.equal(azul.hits.length, 2);
  assert.deepEqual(new Set(azul.hits.map(x => x.record_id)), new Set([b1.record_id, b2.record_id]));
  assert.equal(azul.truncated, false);
  assert.throws(() => store.execute({principal: 'persona-inventada', namespace: 'espacio-azul'}, 'get', {record_id: a.record_id}),
    (e: unknown) => e instanceof CortexError && e.code === 'NOT_FOUND');
  assert.equal(JSON.stringify(azul).includes('secreto rojo'), false);
  assert.equal((store.execute({principal: 'persona-inventada', namespace: 'espacio-rojo'}, 'search', {query: 'azul', limit: 50}) as {hits: unknown[]}).hits.length, 0);
});

test('a request that names another namespace fails closed before it reads or writes', t => {
  const {store} = fixture(t);
  const scope = {principal: 'persona-inventada', namespace: 'espacio-rojo'};
  assert.throws(() => store.execute(scope, 'search', {namespace: 'espacio-azul', query: 'mango', limit: 5}),
    (e: unknown) => e instanceof CortexError && e.code === 'UNAUTHORIZED');
  assert.throws(() => store.execute(scope, 'observe', {namespace: 'espacio-azul', idempotency_key: 'k', source_ref: 'r', observed_at: at, text: 'invento'}),
    (e: unknown) => e instanceof CortexError && e.code === 'UNAUTHORIZED');
  assert.equal((store.execute(scope, 'search', {query: 'invento', limit: 5}) as {hits: unknown[]}).hits.length, 0);
});

test('an interruption after a withdrawal is recorded does not expose the text in any namespace', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-aislamiento-caida-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const db = join(dir, 'invented.sqlite');
  const seed = new Store(db);
  const a = observe(seed, 'espacio-rojo', 'k-rojo', 'texto retirado inventado');
  const reason = observe(seed, 'espacio-rojo', 'k-motivo', 'motivo inventado');
  seed.close();
  const interrupted = new Store(db, false, undefined, undefined, {afterWithdrawalRecorded() { throw new Error('caida-inventada'); }});
  t.after(() => interrupted.close());
  assert.throws(() => interrupted.execute({principal: 'persona-inventada', namespace: 'espacio-rojo'}, 'withdraw', {
    record_ids: [a.record_id], reason_record_id: reason.record_id, idempotency_key: 'retirada-1',
  }), /caida-inventada/);
  const own = interrupted.execute({principal: 'persona-inventada', namespace: 'espacio-rojo'}, 'get', {record_id: a.record_id}) as {text: string | null; version: number};
  assert.equal(own.text, null);
  assert.equal(own.version, 2);
  assert.throws(() => interrupted.execute({principal: 'persona-inventada', namespace: 'espacio-azul'}, 'get', {record_id: a.record_id}),
    (e: unknown) => e instanceof CortexError && e.code === 'NOT_FOUND');
});

type Reply = {id?: number; result?: unknown; error?: unknown};

// Starts the MCP server, sends initialize and one search, each after the reply to the previous
// request, and returns every frame the server wrote until it exited.
async function searchOverMcp(t: TestContext, identity: string, db: string) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', identity, db],
    {cwd: root, stdio: ['pipe', 'pipe', 'pipe']});
  t.after(() => { child.kill(); });
  const closed = once(child, 'close');
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const replies: Reply[] = [];
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  const send = (message: object) => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
  const reply = async (id: number) => {
    for (;;) {
      const line = await lines.next();
      assert.ok(!line.done, `no reply to request ${id}; stderr: ${errors}`);
      const frame = JSON.parse(line.value) as Reply;
      replies.push(frame);
      if (frame.id === id) return frame;
    }
  };
  send({id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'inventado', version: '1'}}});
  assert.ok((await reply(1)).result, 'the server must initialise');
  send({method: 'notifications/initialized'});
  send({id: 2, method: 'tools/call', params: {name: 'cortex_search', arguments: {query: 'secreto', limit: 5}}});
  const call = await reply(2);
  child.stdin.end();
  for (let line = await lines.next(); !line.done; line = await lines.next()) replies.push(JSON.parse(line.value) as Reply);
  await closed;
  return {replies, call};
}

test('MCP with an expired identity answers without any data of the namespace', {timeout: HANG_MS}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-aislamiento-mcp-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const db = join(dir, 'invented.sqlite');
  const seed = new Store(db);
  const {record_id} = observe(seed, 'espacio-rojo', 'k-rojo', 'secreto solo rojo');
  seed.close();
  const identity = join(dir, 'identity.json');
  const scope = {principal: 'persona-inventada', namespace: 'espacio-rojo'};

  // Control: with a valid identity this very search finds the record, so its absence below means something.
  writeFileSync(identity, JSON.stringify(scope));
  const valid = await searchOverMcp(t, identity, db);
  assert.equal(JSON.stringify(valid.call).includes(record_id), true, JSON.stringify(valid.call));

  writeFileSync(identity, JSON.stringify({...scope, expires_at: '2020-01-01T00:00:00Z'}));
  const {replies, call} = await searchOverMcp(t, identity, db);
  // A search hit carries no text: the id and the source reference are what a leak would show.
  for (const secret of ['secreto solo rojo', record_id, 'ref-k-rojo']) {
    assert.equal(replies.some(x => JSON.stringify(x).includes(secret)), false, secret);
  }
  assert.equal(JSON.stringify(call).includes('IDENTITY_EXPIRED'), true);
});

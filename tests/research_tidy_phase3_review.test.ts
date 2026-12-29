// What an independent review found in the harness of research/prototypes/limpieza-fase3. A made-up model and a made-up
// assistant; no real model, no network outside this machine.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { readEvents, run, type Assistant } from '../research/prototypes/limpieza-fase3/arnes.ts';
import { simulatedAssistant } from '../research/prototypes/limpieza-fase3/simulado.ts';
import { SessionFailed } from '../research/prototypes/comun/permiso.ts';

function dir(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'cortex-tidy-review-'));
  t.after(() => rmSync(path, {recursive: true, force: true}));
  return path;
}

const excludedRows = (out: string) => !existsSync(join(out, 'runs.jsonl')) ? [] :
  readFileSync(join(out, 'runs.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(row => row.excluded);

/** What stands between the product and the made-up model: it can cut the quota or change what goes out. */
function wire(t: TestContext) {
  const state = {requests: 0, cutAfter: Infinity, change: undefined as ((body: string, request: number) => string) | undefined};
  const original = http.request;
  const refusing = http.createServer((request, response) => {
    request.resume().on('end', () => { response.statusCode = 429; response.end(); });
  });
  refusing.listen(0, '127.0.0.1');
  refusing.unref();
  http.request = ((url: any, options: any, done: any) => {
    const number = ++state.requests;
    const out = number > state.cutAfter;
    const made = original(out ? new URL(`http://127.0.0.1:${(refusing.address() as {port: number}).port}/`) : url, options, done);
    const end = made.end.bind(made);
    made.end = ((body: string) => {
      const sent = state.change ? state.change(body, number) : body;
      made.setHeader('content-length', Buffer.byteLength(sent));
      return end(sent);
    }) as typeof made.end;
    return made;
  }) as typeof http.request;
  syncBuiltinESMExports();
  t.after(() => {
    http.request = original;
    syncBuiltinESMExports();
    refusing.closeAllConnections();
    refusing.close();
  });
  return state;
}

// ── P1-1: a failure that is not of the world stops, and excludes nothing ───

test('P1-1: a cut of the quota, in the exam or in tidying, stops without excluding, and the same command goes on', async t => {
  const out = join(dir(t), 'out');
  const model = wire(t);
  const args = ['--simulated', '--worlds', '1', '--out', out];
  // In the exam, and then after its 360 calls, while the first world is tidied.
  for (const cutAfter of [0, 361]) {
    Object.assign(model, {requests: 0, cutAfter});
    const found = await run(args);
    assert.equal(found.stopped, 'provider', `cut after ${cutAfter}`);
    assert.deepEqual(found.excluded, [], `cut after ${cutAfter}`);
    assert.deepEqual(excludedRows(out), []);
  }
  Object.assign(model, {requests: 0, cutAfter: Infinity});
  const done = await run(args);
  assert.equal(done.stopped, null);
  assert.equal(done.worlds, 1);
});

const events = (subtype: string) => [{type: 'system', subtype: 'init', tools: []},
  {type: 'result', subtype, is_error: true, result: 'usage limit reached', usage: {input_tokens: 10, output_tokens: 1}}];

test('P1-1: a session the account or the provider cut stops the run; one that fails of itself excludes its world', async t => {
  const out = join(dir(t), 'out');
  const good = simulatedAssistant();
  const args = ['--simulated', '--worlds', '2', '--out', out];
  for (const phase of ['tidy', 'answer']) {
    const down: Assistant = async task => {
      if (task.phase === phase) throw new SessionFailed();
      return good(task);
    };
    const found = await run(args, {assistant: down});
    assert.equal(found.stopped, 'provider', phase);
    assert.deepEqual(found.excluded, [], phase);
  }
  // The first world answers what cannot be read; the second goes over the money of its session.
  const failing: Assistant = async task => {
    if (task.phase === 'tidy') return good(task);
    if (task.world.index === 0) return {final: 'no lo sé', calls: 0};
    return readEvents(events('error_max_budget_usd'), []);
  };
  const found = await run(args, {assistant: failing});
  assert.deepEqual(found.excluded, ['w00', 'w01']);
  assert.equal(found.stopped, null);
});

// SC-036 with SC-034: a note whose date came is not told as usable, by any way that answers that question. Whether the
// day came is what src/review.ts says of the note in a read. The dates are far in the past and far ahead, so no case
// depends on the day it runs. All data is invented.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HANG_MS } from './support/hang.ts';
import { type Json, NODE_FLAGS, proposalsFixture, root } from './support/proposals.ts';

const PAST = '2001-01-01', AHEAD = '2098-01-01';

function world(t: TestContext) {
  const f = proposalsFixture(t);
  let n = 0;
  const env = () => ({...process.env, CORTEX_PROPOSALS_DB: f.proposals});
  const run = (args: string[], input?: Json) => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', ...args],
    {cwd: root, encoding: 'utf8', input: input === undefined ? '' : JSON.stringify(input), env: env(), timeout: HANG_MS});
  const ok = (args: string[], input?: Json) => {
    const done = run(args, input);
    assert.equal(done.status, 0, `${args[0]} ${done.stdout}${done.stderr}`);
    return JSON.parse(done.stdout) as Json;
  };
  const command = (name: string, input: Json) => ok([name, f.scopePath, f.database], input);
  const note = (text: string, extra: Json = {}) => command('observe', {idempotency_key: `k${++n}`, source_ref: `synthetic:${n}`,
    observed_at: '2000-01-01T00:00:00Z', text, ...extra}).record_id as string;
  const accept = (id: string) => {
    const shown = JSON.parse(f.cli('show', [id, '--json']).stdout).proposal as Json;
    const done = f.cli('accept', [id, '--hash', shown.payload_hash, '--json']);
    assert.equal(done.status, 0, done.stderr);
  };
  // A date, or an answer about it, by the public orders: a proposal and the yes.
  const review = (record_id: string, said: Json) => accept(ok(['review', 'propose', f.scopePath, f.database, f.proposals],
    {record_id, expected_version: 1, ...said, provenance: {source_ref: 'synthetic:review', observed_at: '2000-01-01T00:00:00Z'},
      idempotency_key: `v${++n}`}).proposal_id);
  const why = (record_id: string) => {
    const reply = command('usable', {record_id, expected_version: 1});
    assert.equal(reply.usable, reply.reason === null);
    return reply.reason as string | null;
  };
  const rests = (dependent: string, condition: string) => ok(['depends', 'add', f.scopePath, f.database, dependent, condition, '--json']);
  const revoke = (record_id: string) => command('revoke', {record_id, expected_version: 1, reason: 'inventado', idempotency_key: `r${++n}`});
  return {...f, run, ok, note, review, why, rests, revoke};
}

async function mcp(t: TestContext, w: ReturnType<typeof world>) {
  const client = new Client({name: 'cortex-review-test', version: '1.0.0'});
  await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
    args: [...NODE_FLAGS, 'src/mcp.ts', w.scopePath, w.database], env: process.env as Record<string, string>}));
  t.after(() => client.close());
  return async (record_id: string) => {
    const {structuredContent} = await client.callTool({name: 'cortex_usable', arguments: {record_id, expected_version: 1}}) as Json;
    const reply = (structuredContent.data ?? structuredContent) as Json;
    assert.equal(reply.usable, reply.reason === null);
    return reply.reason as string | null;
  };
}

test('a note past its date is not told as usable, in the terminal or over MCP; one without a date or not yet due is', {timeout: HANG_MS}, async t => {
  const w = world(t);
  const note = (name: string, said?: Json) => {
    const id = w.note(`regla inventada ${name}`);
    if (said) w.review(id, said);
    return id;
  };
  const cases: Array<[string, string, string | null]> = [
    ['past «vale hasta»', note('a', {valid_until: PAST}), 'review_date_passed'],
    ['past «repasar el»', note('b', {review_on: PAST}), 'review_date_passed'],
    ['no date', note('c'), null],
    ['«vale hasta» ahead', note('d', {valid_until: AHEAD}), null],
    ['«repasar el» ahead', note('e', {review_on: AHEAD}), null],
  ];
  const withdrawn = note('f', {valid_until: PAST});
  w.revoke(withdrawn);
  cases.push(['withdrawn, with a past date', withdrawn, 'withdrawn']);
  const ask = await mcp(t, w);
  for (const [name, id, reason] of cases) {
    assert.equal(w.why(id), reason, `terminal: ${name}`);
    assert.equal(await ask(id), reason, `MCP: ${name}`);
  }
});

test('the answer follows what the person last said of the date', {timeout: HANG_MS}, t => {
  const w = world(t);
  const id = w.note('regla inventada que se repasa', {});
  w.review(id, {valid_until: PAST});
  assert.equal(w.why(id), 'review_date_passed');
  w.review(id, {still_valid: true, valid_until: AHEAD});
  assert.equal(w.why(id), null);
  w.review(id, {review_on: PAST});
  assert.equal(w.why(id), 'review_date_passed');
  w.review(id, {no_date: true});
  assert.equal(w.why(id), null);
});

// «Only while that one holds»: a note past its date is not known to hold.
test('a note that rests on one past its date, directly or through another, is not told as usable', {timeout: HANG_MS}, t => {
  const w = world(t);
  const spec = w.note('especificación inventada'), rule = w.note('regla inventada'), derived = w.note('uso inventado de la regla');
  const other = w.note('otra regla inventada');
  w.rests(rule, spec);
  w.rests(derived, rule);
  w.review(spec, {valid_until: AHEAD});
  assert.deepEqual([w.why(rule), w.why(derived), w.why(other)], [null, null, null]);
  w.review(spec, {valid_until: PAST});
  assert.deepEqual([w.why(spec), w.why(rule), w.why(derived), w.why(other)],
    ['review_date_passed', 'review_date_passed', 'review_date_passed', null]);
});

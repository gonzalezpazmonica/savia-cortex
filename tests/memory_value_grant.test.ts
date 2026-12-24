// The EC-03 grant gate of a real run. Every grant here is invented test data, and the only `claude`
// on PATH is a stand-in: no model is ever called.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../scripts/memory_value.ts';

const OTHER_PROVIDERS = ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'ANTHROPIC_BASE_URL'];
const clean = (...args: string[]) => args[0] === 'status' ? '' : 'abc';
const VALID = {provider: 'anthropic', deadline: '2999-01-01T00:00:00Z', maxTokens: 100_000_000, requests: 100_000, currency: 'USD'};

type Usage = {usage?: object; num_turns?: number};

// Sets up a directory with a stand-in client as the whole PATH. `launched` counts every start of it,
// `--version` included.
function setup(t: TestContext, result: Usage = {usage: {input_tokens: 100_000, output_tokens: 10_000,
  cache_creation_input_tokens: 20_000, cache_read_input_tokens: 20_000}, num_turns: 4}) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-grant-'));
  const launches = join(dir, 'launches');
  writeFileSync(join(dir, 'claude'), `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(launches)}, process.argv[2] + '\\n');
if (process.argv[2] === '--version') { console.log('2.0.0 (Claude Code)'); process.exit(0); }
const at = process.argv.indexOf('--allowedTools');
console.log(JSON.stringify({type: 'system', subtype: 'init', tools: at < 0 ? [] : process.argv[at + 1].split(','),
  mcp_servers: [{name: 'memoria', status: 'connected'}]}));
console.log(JSON.stringify({type: 'result', subtype: 'success', is_error: false, result: 'x', total_cost_usd: 0.01,
  ...${JSON.stringify(result)}}));
`);
  chmodSync(join(dir, 'claude'), 0o700);
  const saved = {...process.env};
  process.env.PATH = dir;
  for (const name of OTHER_PROVIDERS) delete process.env[name];
  t.after(() => { process.env = saved; rmSync(dir, {recursive: true, force: true}); });
  let outs = 0;
  return {
    dir,
    grant(content: unknown, name = 'grant.json') {
      const path = join(dir, name);
      writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content));
      return path;
    },
    run(grant: string | null, out = join(dir, `out-${++outs}`)) {
      return main(['run', '--runner', 'claude', '--model', 'm', '--max-usd', '5', '--confirm-spend', '--out', out,
        ...(grant === null ? [] : ['--grant', grant])], clean) as Promise<{stopped: string | null}>;
    },
    launched: () => existsSync(launches) ? readFileSync(launches, 'utf8').split('\n').filter(Boolean) : [],
    calls() { return this.launched().filter(arg => arg === '-p').length; },
  };
}

test('no grant: the run is refused before anything is launched', async t => {
  const s = setup(t);
  await assert.rejects(s.run(null), /EC-03 grant.*--grant/);
  await assert.rejects(s.run(join(s.dir, 'absent.json')), /EC-03 grant/);
  await assert.rejects(s.run(s.grant('not json')), /EC-03 grant/);
  await assert.rejects(s.run(s.grant([VALID])), /EC-03 grant/);
  assert.deepEqual(s.launched(), []);
});

for (const field of Object.keys(VALID) as Array<keyof typeof VALID>) {
  test(`a grant without ${field} is refused before anything is launched`, async t => {
    const s = setup(t);
    const {[field]: _, ...rest} = VALID;
    await assert.rejects(s.run(s.grant(rest)), new RegExp(`EC-03 grant.*${field}`));
    await assert.rejects(s.run(s.grant({...rest, [field]: null})), new RegExp(`EC-03 grant.*${field}`));
    await assert.rejects(s.run(s.grant({...rest, [field]: ''})), new RegExp(`EC-03 grant.*${field}`));
    assert.deepEqual(s.launched(), []);
  });
}

test('a grant with a value that does not fix a limit is refused', async t => {
  const s = setup(t);
  for (const [field, value] of [['provider', 'otro'], ['currency', 'EUR'], ['deadline', '2999-01-01'],
    ['deadline', '2999-02-30T00:00:00Z'], ['deadline', 32503680000000], ['maxTokens', 0], ['maxTokens', '900000'],
    ['maxTokens', 1.5], ['requests', -1], ['requests', 1e300]] as const) {
    await assert.rejects(s.run(s.grant({...VALID, [field]: value})), new RegExp(`EC-03 grant.*${field}`), `${field}=${value}`);
  }
  assert.deepEqual(s.launched(), []);
});

test('an expired grant is refused before anything is launched', async t => {
  const s = setup(t);
  await assert.rejects(s.run(s.grant({...VALID, deadline: '2020-01-01T00:00:00Z'})), /EC-03 grant.*expired/);
  assert.deepEqual(s.launched(), []);
});

test('no call starts if it could end after the deadline', async t => {
  const s = setup(t);
  const soon = new Date(Date.now() + 60_000).toISOString().slice(0, 19) + 'Z';
  assert.match((await s.run(s.grant({...VALID, deadline: soon}))).stopped!, /grant.*deadline/);
  assert.equal(s.calls(), 0);
});

test('the grant stops the run before its tokens run out, and then refuses another output directory', async t => {
  const s = setup(t);
  const grant = s.grant({...VALID, maxTokens: 500_000});
  assert.match((await s.run(grant)).stopped!, /grant.*tokens/);
  // 150 000 per call and 200 000 set aside before each one: the fourth could pass 500 000.
  assert.equal(s.calls(), 3);
  const before = s.launched().length;
  await assert.rejects(s.run(grant), /EC-03 grant.*exhausted.*tokens/);
  assert.equal(s.launched().length, before);
});

test('the grant stops the run before its requests run out, and then refuses to go on', async t => {
  const s = setup(t);
  const grant = s.grant({...VALID, requests: 28});
  assert.match((await s.run(grant)).stopped!, /grant.*requests/);
  // 4 per call and 20 set aside before each one.
  assert.equal(s.calls(), 3);
  await assert.rejects(s.run(grant), /EC-03 grant.*exhausted.*requests/);
  assert.equal(s.calls(), 3);
});

test('a call that reports no usage is charged everything set aside for it', async t => {
  for (const result of [{}, {usage: {input_tokens: 5}, num_turns: 0}]) {
    const s = setup(t, result);
    assert.match((await s.run(s.grant({...VALID, maxTokens: 500_000}))).stopped!, /grant.*tokens/);
    assert.equal(s.calls(), 2);
  }
});

test('a damaged usage record or a second run on the same grant fail closed', async t => {
  const s = setup(t);
  const grant = s.grant(VALID);
  for (const damaged of ['{"id":"a","tokens":', '{"id":"a","tokens":-5,"requests":1}\n']) {
    writeFileSync(`${grant}.usage.jsonl`, damaged);
    await assert.rejects(s.run(grant), /EC-03 grant.*usage/);
  }
  rmSync(`${grant}.usage.jsonl`);
  writeFileSync(`${grant}.usage.jsonl.lock`, '');
  await assert.rejects(s.run(grant), /EC-03 grant.*lock/);
  assert.equal(s.calls(), 0);
});

test('a client pointed at another provider is refused, and so is a grant inside the repository', async t => {
  const s = setup(t);
  const grant = s.grant(VALID);
  for (const name of OTHER_PROVIDERS) {
    process.env[name] = '1';
    await assert.rejects(s.run(grant), new RegExp(`EC-03 grant.*${name}`));
    delete process.env[name];
  }
  await assert.rejects(s.run(fileURLToPath(new URL('../package.json', import.meta.url))), /outside the repository/);
  assert.deepEqual(s.launched(), []);
});

test('the preregistration shows how a real run takes its grant', () => {
  const doc = readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');
  for (const line of doc.split('\n').filter(l => l.includes('--runner claude'))) assert.match(line, /--grant /);
  for (const field of Object.keys(VALID)) assert.ok(doc.includes(`\`${field}\``), field);
});

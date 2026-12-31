// SC-010 acceptance criterion B12: MCP searches in a loop during a load of 6 batches. Full batches, one
// near 8 MiB of stdin, one that retires 500 records of 64 KiB and one that withdraws exactly 1000
// records of 64 KiB, 16 named and 984 derived.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { Store } from '../src/store.ts';
import { batchOf, type BatchReply, filler, observation, retirement, workspace } from './support/batch.ts';

const scope = {principal: 'fixture', namespace: 'one'};
const root = fileURLToPath(new URL('..', import.meta.url));

// No cap on the whole test: it is as long as its work. Each wait ends at HANG_MS on its own (the CLI
// processes in support/batch.ts, the calls through the preload).
test('B12: searches over MCP never fail with UNAVAILABLE during the load', async t => {
  const ws = workspace(t);
  // Seeded through the CLI in batches under 8 MiB.
  const seed = (label: string, count: number) => {
    const ids: string[] = [];
    for (let from = 0; from < count; from += 127) {
      ids.push(...ws.ok('batch', batchOf(Array.from({length: Math.min(127, count - from)}, (_, i) =>
        observation(`${label}-${from + i}`, filler(`${label} ${from + i}`, 65_000))))).observe.map(item => item.record_id));
    }
    return ids;
  };
  const cascade = seed('cascade', 1000);
  const roots = cascade.slice(0, 16);
  const derived = cascade.slice(16);
  const store = new Store(ws.database);
  try {
    let from = 0;
    roots.forEach((id, i) => {
      const children = derived.slice(from, from += i < 8 ? 62 : 61);
      store.execute(scope, 'claim_add', {statement: 'a synthetic conclusion', idempotency_key: `claim-${i}`,
        support: [{record_id: id}, ...children.map(child => ({record_id: child, derived_from: id}))]});
    });
    assert.equal(from, 984);
  } finally {
    store.close();
  }
  const plain = seed('plain', 500);

  const small = (b: number) => batchOf(Array.from({length: 500}, (_, i) => observation(`small-${b}-${i}`, filler(`small ${b} ${i}`, 2048))));
  const large = batchOf(Array.from({length: 500}, (_, i) => observation(`large-${i}`, filler(`large ${i}`, 16_000))));
  const size = Buffer.byteLength(JSON.stringify(large));
  assert.ok(size > 7.5 * 1024 * 1024 && size <= 8 * 1024 * 1024, `stdin of ${size} bytes`);
  const load = [small(0), large, batchOf(undefined, plain.map(id => retirement(id))),
    batchOf(undefined, roots.map(id => retirement(id))), small(1), small(2)];

  // The deadline of a call at its maximum: what is checked is that every search answers, not how soon.
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    env: {...process.env as Record<string, string>, CORTEX_MCP_DEADLINE_MS: '60000'},
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', ws.scope, ws.database]});
  const client = new Client({name: 'sc010-b12', version: '0.0.0'});
  t.after(() => client.close());
  await client.connect(transport);

  const seen: Record<string, number> = {};
  const answeredDuring: number[] = [];
  let loading = true;
  const reading = (async () => {
    while (loading) {
      const reply = await client.callTool({name: 'cortex_search', arguments: {query: 'small', limit: 5}}, CallToolResultSchema);
      const code = reply.isError ? (reply.content as {text: string}[])[0].text : 'OK';
      seen[code] = (seen[code] ?? 0) + 1;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  })();
  const replies: BatchReply[] = [];
  try {
    for (const input of load) {
      const before = seen.OK ?? 0;
      const run = await ws.cliAsync('batch', input);
      assert.equal(run.status, 0, run.stderr);
      replies.push(JSON.parse(run.stdout));
      answeredDuring.push((seen.OK ?? 0) - before);
    }
  } finally {
    loading = false;
    await reading;
  }
  t.diagnostic(`searches by outcome: ${JSON.stringify(seen)}; answered during each batch: ${answeredDuring.join(', ')}`);
  assert.equal(seen.UNAVAILABLE, undefined, JSON.stringify(seen));
  // A read held for almost the whole wait ends as DEADLINE_EXCEEDED, not UNAVAILABLE: every one must answer.
  assert.deepEqual(Object.keys(seen), ['OK'], JSON.stringify(seen));
  for (const [i, count] of answeredDuring.entries()) assert.ok(count > 0, `no search answered during batch ${i + 1}`);
  // The batch at the limit is applied: 16 named and 984 derived, and the 500 of the batch before.
  assert.equal(replies[3].retire.length, 16);
  assert.match(replies[3].watermark!, /^1500:/);
});

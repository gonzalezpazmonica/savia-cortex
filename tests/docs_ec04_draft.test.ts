// docs/contracts/receipts/EC-04-acceptance-draft.md is evidence the operator signs from, so it
// must match the tree it ships in and be reproducible from its own text. The document is read only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TOOLS } from '../src/mcp_schema.ts';

const draft = readFileSync(new URL('../docs/contracts/receipts/EC-04-acceptance-draft.md', import.meta.url), 'utf8');
const section = (title: string): string => {
  const start = draft.indexOf(`\n## ${title}\n`);
  assert.ok(start >= 0, `section ${title} is missing`);
  const end = draft.indexOf('\n## ', start + 1);
  return draft.slice(start, end < 0 ? draft.length : end);
};
const blocks = (language: string): string[] =>
  [...section('Commands').matchAll(new RegExp('^```' + language + '\\n([\\s\\S]*?)^```', 'gm'))].map(m => m[1]!);

test('the draft does not describe the SC-007 A5 gate as missing', () => {
  assert.doesNotMatch(draft, /A5 gate, not implemented/);
});

test('E3 is reported as dependent on host load, with every test seen failing', () => {
  const row = draft.split('\n').find(line => line.startsWith('| E3 |'))!;
  assert.match(row, /load/);
  const misses = section('Misses and deviations');
  for (const file of ['mcp_cancellation', 'mcp_startup_faults', 'mcp_real_client']) {
    assert.match(misses, new RegExp(`tests/${file}\\.test\\.ts`));
  }
  assert.match(section('Before acceptance'), /unloaded host/);
});

test('the Claude Code run can be repeated from the text: server config, prompts and calls', () => {
  assert.doesNotMatch(draft, /<make exactly the calls asked>/);
  const [config] = blocks('json');
  assert.ok(config, 'no server configuration block');
  const server = JSON.parse(config).mcpServers.cortex;
  assert.ok(server.args.some((a: string) => a.endsWith('tests/mcp_tee_server.ts')));
  const calls = blocks('text').join('\n').split('\n')
    .map(line => /^\d+\. (cortex_[a-z]+) with (\{.*\})$/.exec(line))
    .filter(m => m !== null);
  assert.ok(calls.length >= 12, `only ${calls.length} calls listed`);
  for (const [, , args] of calls) JSON.parse(args!);
  // `cortex_find` (SC-009, provisional) and `cortex_history` were published after the recorded run: the draft has to
  // say so instead of listing calls that were never made.
  assert.deepEqual([...new Set(calls.map(m => m[1]))].sort(),
    TOOLS.map(t => t.name).filter(name => !['cortex_find', 'cortex_history', 'cortex_context', 'cortex_explain', 'cortex_usable'].includes(name)).sort());
  assert.match(draft, /`cortex_find` and `cortex_history` were published after this run[^.]*not covered/);
  assert.match(draft, /`cortex_context` and `cortex_explain` were published after this run[^.]*not covered/);
  assert.match(draft, /`cortex_usable` was published after this run[^.]*not covered/);
  // Data the calls refer to: every synthetic record is created by a listed command.
  const setup = blocks('sh').join('\n');
  for (const marker of ['WITHDRAWN-MARKER-7731', 'FOREIGN-MARKER-5512']) assert.ok(setup.includes(marker), marker);
});

test('no evidence category rests on the Claude Code run, which EC-04 leaves outside its contract', () => {
  const rows = section('Evidence').split('\n').filter(line => /^\| E[1-5] \|/.test(line));
  assert.equal(rows.length, 5);
  for (const row of rows) assert.doesNotMatch(row, /Claude/i, row.slice(0, 6));
});

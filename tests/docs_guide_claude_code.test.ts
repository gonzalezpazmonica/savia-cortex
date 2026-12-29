// docs/guides/local-claude-code.md must work as written in one shell, and must describe the
// tools and answers the server really publishes. The document is read only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TOOL_VERSIONS, TOOLS, envelope, statusData } from '../src/mcp_schema.ts';

const guide = readFileSync(new URL('../docs/guides/local-claude-code.md', import.meta.url), 'utf8');

test('every npm run cortex block runs from the clone, also after a step that moved to another folder', () => {
  let folder = '';
  let checked = 0;
  for (const [, block] of guide.matchAll(/^ *```sh\n([\s\S]*?)^ *```/gm)) {
    for (const line of block!.split('\n')) {
      const moved = /^\s*cd (\S+)/.exec(line);
      if (moved) folder = moved[1]!;
      if (/npm run\b.*\bcortex\b/.test(line)) {
        assert.equal(folder, '~/savia-cortex', `runs from "${folder}": ${line.trim()}`);
        checked++;
      }
    }
  }
  assert.ok(checked >= 6, `only ${checked} commands checked`);
});

test('the guide names exactly the tools the server publishes, and no other cortex tool', () => {
  const published = TOOLS.map(tool => tool.name).sort();
  const named = [...new Set(guide.match(/\bcortex_[a-z_]+/g))].sort();
  assert.deepEqual(named, published);
  assert.doesNotMatch(guide, /two tools|Only `cortex_status` and `cortex_search`/);
  assert.doesNotMatch(guide, /does not receive the text/);
});

test('the introduction limits the local promise to Cortex and says what reaches the model provider', () => {
  const intro = guide.slice(0, guide.indexOf('## 1.'));
  assert.doesNotMatch(intro, /Everything stays on your computer/);
  assert.match(intro, /Cortex makes no network calls/);
  // True only while no model is configured (SC-022).
  assert.match(intro, /Cortex makes no network calls and uses no AI model unless you configure one/);
  assert.match(intro, /Claude Code[^\n]*reads[^\n]*model provider/);
});

test('the examples show what the commands of the merged tree print', () => {
  // revoke reports the watermark that restore asks for; the server logs its shutdown.
  assert.match(guide, /\{"record_id":"[^"]+","version":2,"receipt":"[^"]+","watermark":"1:[0-9a-f…]+"\}/);
  assert.ok(guide.includes('{"event":"SHUTDOWN","store":"closed"}'));
});

test('the status example is the envelope the server answers', () => {
  assert.ok(guide.includes(JSON.stringify(envelope(statusData(1, null), TOOL_VERSIONS.cortex_status))));
});

test('what the guide says the server cannot write is limited to the launch without proposals', () => {
  for (const lead of ['**No writes through Claude Code.**', '**`UNKNOWN_TOOL`.**']) {
    const line = guide.split('\n').find(text => text.startsWith(`- ${lead}`))!;
    assert.match(line, /without `--proposals`/, lead);
  }
});

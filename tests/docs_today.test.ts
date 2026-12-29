// README, ROADMAP and the Digital Brain plan against the tree: what they say exists, is missing or is pending.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PROPOSAL_TOOLS } from '../src/mcp_propose.ts';
import { TOOLS } from '../src/mcp_schema.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const flat = (path: string) => read(path).replace(/\s+/g, ' ');
const sections = (path: string) => [...read(path).matchAll(/^## (.+)$/gm)].map(match => match[1]);

test('README starts with what it does today and a five minute try; what is missing comes apart', () => {
  assert.deepEqual(sections('README.md').slice(0, 3), ['What Cortex does today', 'Try it in five minutes', 'Not built yet']);
  const [, after] = read('README.md').split('\n## What Cortex does today\n');
  const today = after.split('\n## Not built yet\n')[0];
  const operations = [...read('src/cli.ts').match(/const operations = \[([^\]]+)\]/)![1].matchAll(/'(\w+)'/g)].map(match => match[1]);
  for (const name of [...operations, 'proposals', ...[...TOOLS, ...PROPOSAL_TOOLS].map(tool => tool.name)]) {
    assert.match(today, new RegExp(`\`${name}\``), name);
  }
});

test('README and ROADMAP do not call pending what is in the tree, nor promise what is not', () => {
  const readme = flat('README.md');
  assert.doesNotMatch(readme, /MCP, the complete decision workflow[^.]*are pending/);
  assert.doesNotMatch(readme, /compare the standalone Vaults interface/);
  assert.doesNotMatch(readme, /preferred retrieval candidate|current candidate for the core/);
  assert.doesNotMatch(readme, /A separate evaluator checks it, and/);
  const missing = read('README.md').split('\n## Not built yet\n')[1].split('\n## ')[0];
  assert.match(missing, /evaluator/);
  assert.match(missing, /dissent/i);
  assert.match(missing, /src\/claims\.ts/);
  assert.match(readme, /PROVISIONAL, not accepted[^|]*?55\.6 %[^.]*70 %/);
  const roadmap = read('ROADMAP.md');
  const row = (stage: string) => roadmap.split('\n').find(line => line.startsWith(`| ${stage} `))!;
  for (const stage of ['G2', 'G3', 'G5']) assert.match(row(stage), /IN PROGRESS/, stage);
  assert.doesNotMatch(row('G2'), /read side only,/);
  for (const stage of ['G3', 'G5']) assert.doesNotMatch(row(stage), /\bMET\b|ACCEPTED \(/, stage);
  assert.doesNotMatch(roadmap, /\*\*Current milestone: G0 reuse audit/);
  assert.match(roadmap, /docs\/plans\/digital-brain\.md/);
});

test('README does not list as missing the yes in the conversation, and says how it is turned on', () => {
  const [before, after] = read('README.md').split('\n## Not built yet\n');
  assert.doesNotMatch(after.split('\n## ')[0], /yes inside the conversation/i);
  const row = before.split('\n').find(line => line.startsWith('| Say yes or no to a proposal '))!;
  assert.match(row, /`--form`[^|]*\(docs\/guides\/form-approval\.md\)/);
});

test('the Digital Brain plan says that find and SC-014 are built, and that find is provisional', () => {
  const plan = flat('docs/plans/digital-brain.md');
  assert.doesNotMatch(plan, /no existe la orden `find`|fuera de `main`|SC-014[^)]*\), sin construir/);
  assert.match(plan, /`find`[^|]*PROVISIONAL[^|]*55,6 %[^|]*70 %/);
  assert.match(plan, /`cortex_find`, `cortex_get`/);
});

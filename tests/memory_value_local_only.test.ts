// The external runner and its grant are future work: this branch must not be able to call a model.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { main, plan } from '../scripts/memory_value.ts';
import { ARMS } from '../scripts/memory_value_score.ts';
import { namedSet } from '../scripts/memory_value_tasks.ts';

const scripts = new URL('../scripts/', import.meta.url);
const doc = () => readFileSync(new URL('../docs/research/memory-value-preregistration.md', import.meta.url), 'utf8');

function scratch(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mv-local-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('the harness has only the local runner: no external one, no grant, no spending options', async t => {
  const out = scratch(t);
  await assert.rejects(main(['run', '--runner', 'claude', '--out', out]), /--runner is falso/);
  for (const flag of ['--model', '--grant', '--max-usd', '--case-usd']) {
    await assert.rejects(main(['run', flag, '1', '--out', out]), /Unknown option/, flag);
  }
  await assert.rejects(main(['run', '--confirm-spend', '--out', out]), /Unknown option/);
  const files = readdirSync(scripts).filter(name => name.startsWith('memory_value'));
  assert.ok(!files.includes('memory_value_grant.ts'));
  for (const name of files) assert.doesNotMatch(readFileSync(new URL(name, scripts), 'utf8'), /claude|\bspawn\b|anthropic/i, name);
});

test('no stored run reaches a verdict, not even one that names another runner', async t => {
  const out = scratch(t);
  const set = namedSet('holdout');
  writeFileSync(join(out, 'run.json'), JSON.stringify({set: 'holdout', runner: 'claude', commit: 'abc',
    tasksSha256: plan('holdout').tasksSha256}));
  writeFileSync(join(out, 'attempts.jsonl'), set.cases.flatMap(c => ARMS.map(arm => JSON.stringify({caseId: c.id, arm,
    answer: '', toolOutputs: '', costUsd: 0, durationMs: 1, turns: 1, overBudget: false}) + '\n')).join(''));
  const result = await main(['report', '--set', 'holdout', '--out', out], () => 'abc') as {complete: boolean; verdict: string};
  assert.deepEqual([result.complete, result.verdict], [true, 'SIN_VEREDICTO']);
});

test('the preregistration leaves the external runner as future work with its own spec, grant and in-call cap', () => {
  const text = doc();
  assert.doesNotMatch(text, /--runner claude|--grant|--confirm-spend/);
  const future = text.split('\n## 10. Trabajo futuro')[1];
  assert.ok(future, 'section 10 is missing');
  assert.match(future, /su propia spec/);
  assert.match(future, /su propio permiso/);
  assert.match(future, /corte la llamada en curso, no solo la siguiente/);
  for (const field of ['provider', 'deadline', 'maxTokens', 'requests', 'currency']) assert.ok(future.includes(`\`${field}\``), field);
});

// The table of discarded changes was measured on a replica of `find`: the replica is in the
// repository, so the table can be repeated, and it answers as `find` does.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { replica } from '../scripts/sc009_variants.ts';
import { Store } from '../src/store.ts';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const dev = JSON.parse(read('tests/fixtures/sc009-development.json')) as
  {sections: Array<[string, string]>; questions: Array<{q: string}>};

test('the replica with the floor by document returns the documents find returns', t => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-variants-'));
  const store = new Store(join(dir, 'store.sqlite'));
  t.after(() => { store.close(); rmSync(dir, {recursive: true, force: true}); });
  const scope = {principal: 'fixture', namespace: 'alpha'};
  dev.sections.forEach(([source_ref, text], i) => store.execute(scope, 'observe',
    {source_ref, text, observed_at: '2026-12-01T10:00:00Z', idempotency_key: `k${i}`}));
  const search = replica(dev.sections);
  let answered = 0;
  for (const {q} of dev.questions) {
    const found = (store.execute(scope, 'find', {query: q, limit: 50}) as {hits: Array<{source_ref: string}>})
      .hits.map(hit => hit.source_ref).sort();
    assert.deepEqual(search(q, {docfloor: true}, 50).sort(), found, q);
    if (found.length > 0) answered++;
  }
  assert.ok(answered > 5, `only ${answered} questions had hits`);
});

// Seven terms need three: 'Riego' holds two and another section of its document the third.
test('the floor by document and the floor of the exam differ in the replica as described', () => {
  const search = replica([
    ['doc:huerto', 'Riego\nLos tomates se riegan al amanecer.'],
    ['doc:huerto', 'Lugar\nDentro del invernadero.'],
  ]);
  const query = 'tomates amanecer invernadero quasar nebula walrus obsidiana';
  assert.deepEqual(search(query, {docfloor: true}), ['doc:huerto']);
  assert.deepEqual(search(query, {}), []);
});

test('the report of the discarded changes names the script that repeats them', () => {
  const report = read('docs/research/sc009-after-exam.md');
  assert.match(report, /scripts\/sc009_variants\.ts --corpus-repo/);
  assert.doesNotMatch(report, /replica is not in the repository/);
});

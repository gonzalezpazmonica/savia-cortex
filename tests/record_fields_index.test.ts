// SC-006 annex A4: a text that leaves its note leaves the text index too. search and find would not show a
// leftover, so these read the terms the index holds. Invented data only.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';
import { OBSERVED, proposalsFixture, revokeInput, scope, type Json } from './support/proposals.ts';

const OLD = 'zarzamora';
const NEW = 'frambuesa';

const trigrams = (word: string) => Array.from({length: word.length - 2}, (_, at) => word.slice(at, at + 3));

// The trigrams of `word` that the text index of the namespace still holds.
function indexed(database: string, word: string): string[] {
  const db = new DatabaseSync(database);
  try {
    db.exec("CREATE VIRTUAL TABLE temp.terms USING fts5vocab(main, 'fts_ns_1', 'row')");
    const held = new Set(db.prepare('SELECT term FROM temp.terms').all().map(row => String(row.term)));
    return trigrams(word).filter(term => held.has(term));
  } finally { db.close(); }
}

// A note saved with the old word and then corrected to the new one.
function corrected(t: TestContext) {
  const f = proposalsFixture(t);
  const old = f.main(store => (store.execute(scope, 'observe',
    {source_ref: 'fixture:a', observed_at: OBSERVED, text: OLD, idempotency_key: 'a'}) as {record_id: string}).record_id);
  assert.deepEqual(indexed(f.database, OLD), trigrams(OLD), 'the test reads the index');
  const p = f.propose('correct' as 'observe', {record_id: old, expected_version: 1, text: NEW, reason: 'cambió la fruta',
    provenance: {source_ref: 'fixture:client', observed_at: OBSERVED}, idempotency_key: 'c'});
  const run = f.cli('accept', [p.proposal_id, '--hash', p.payload_hash, '--json']);
  assert.equal(run.status, 0, run.stderr);
  const now = (JSON.parse(run.stdout) as Json).applied.record_id as string;
  return {f, old, now};
}

// Checked with the database that wrote open and closed, and again after it is opened and closed once more.
function check(database: string, gone: string[], kept: string[]) {
  const look = (when: string) => {
    for (const word of gone) assert.deepEqual(indexed(database, word), [], `${word} ${when}`);
    for (const word of kept) assert.deepEqual(indexed(database, word), trigrams(word), `${word} ${when}`);
  };
  look('after writing');
  new Store(database).close();
  look('after opening again');
}

test('a corrected note leaves the text index', t => {
  const {f} = corrected(t);
  check(f.database, [OLD], [NEW]);
});

for (const [name, which] of [['the note in force', 'now'], ['the old version', 'old']] as const) {
  test(`after a correction, withdrawing ${name} leaves no old text in the index`, t => {
    const made = corrected(t);
    const {f} = made;
    f.main(store => store.execute(scope, 'revoke',
      revokeInput(made[which], 'r', which === 'now' ? 1 : 2) as never));
    check(f.database, which === 'now' ? [OLD, NEW] : [OLD], which === 'now' ? [] : [NEW]);
  });
}

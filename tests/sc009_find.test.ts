import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Store } from '../src/store.ts';

// SC-009 step 2: query terms, approximate stems, fields, relevance floor and order (R-6 to R-8).
const SCOPE = {principal: 'fixture', namespace: 'alpha'};
type Json = Record<string, any>;

function base(t: TestContext, records: Array<[string, string]>) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-'));
  const store = new Store(join(dir, 'store.sqlite'));
  t.after(() => { store.close(); rmSync(dir, {recursive: true, force: true}); });
  records.forEach(([ref, text], i) => store.execute(SCOPE, 'observe',
    {source_ref: ref, observed_at: '2026-12-01T10:00:00Z', text, idempotency_key: `k${i}`}));
  const find = (query: string, limit = 50) => store.execute(SCOPE, 'find', {query, limit}) as Json;
  return {store, find};
}

const RECORDS: Array<[string, string]> = [
  ['manual/backup.md', '# Copias de seguridad\nLa restauración recupera una base desde un fichero exportado.'],
  ['manual/revocation.md', '\n\n## Revoking records\nA revoked record loses its text; exports omit it.'],
  ['manual/identity.md', 'Caducidad de la identidad\nLa identidad expira en la fecha declarada.'],
  ['notes/tide.md', 'Tide table\nHigh tide reaches the harbor twice a day.'],
];
const refs = (result: Json) => result.hits.map((hit: Json) => hit.source_ref);
const matched = (hit: Json) => Object.fromEntries(hit.matched_terms.map((m: Json) => [m.term, m.fields]));

test('R-6: a query of stopwords and one-character terms has no searchable terms', t => {
  const {find} = base(t, RECORDS);
  assert.deepEqual(find('¿Cómo es que el de la x? How is it?'), {
    outcome: 'no_searchable_terms', terms: [],
    ignored_terms: ['como', 'es', 'que', 'el', 'de', 'la', 'x', 'how', 'is', 'it'],
    required_matches: 0, hits: [], truncated: false,
  });
});

test('R-6: records below the floor are not offered, and nothing_relevant says so', t => {
  const {find} = base(t, RECORDS);
  // Seven terms need ceil(7/3) = 3 distinct ones; the tide note holds two.
  const result = find('tide harbor zeppelin quasar nebula walrus obsidian');
  assert.deepEqual(result, {
    outcome: 'nothing_relevant', terms: ['tide', 'harbor', 'zeppelin', 'quasar', 'nebula', 'walrus', 'obsidian'],
    ignored_terms: [], required_matches: 3, hits: [], truncated: false,
  });
  assert.equal(find('zeppelin').outcome, 'nothing_relevant');
});

test('the floor is 1 for up to three terms, then max(2, ceil(n/3))', t => {
  const {find} = base(t, RECORDS);
  const words = ['tide', 'harbor', 'walrus', 'obsidian', 'quasar', 'nebula', 'zeppelin', 'cobalt', 'juniper', 'maple'];
  const floor = [1, 1, 1, 2, 2, 2, 3, 3, 3, 4];
  floor.forEach((required, i) => {
    const result = find(words.slice(0, i + 1).join(' '));
    assert.equal(result.required_matches, required, `${i + 1} terms`);
    assert.equal(result.outcome, required <= Math.min(2, i + 1) ? 'matches' : 'nothing_relevant', `${i + 1} terms`);
  });
});

test('terms are lowercased, stripped of diacritics and deduplicated; stems are prefixes', t => {
  const {find} = base(t, RECORDS);
  const result = find('RESTAURACIÓN restauracion Restauraciones');
  assert.deepEqual(result.terms, ['restauracion', 'restauraciones']);
  assert.deepEqual(refs(result), ['manual/backup.md']);
  // 'revoke' (6) matches words starting with 'revok'; a four-letter term matches the whole word only.
  assert.deepEqual(refs(find('revoke')), ['manual/revocation.md']);
  assert.deepEqual(refs(find('harb')), []);
  assert.deepEqual(refs(find('harbor')), ['notes/tide.md']);
  // A prefix keeps at least five characters, and long words lose two.
  assert.deepEqual(refs(find('tables')), ['notes/tide.md']);
  assert.deepEqual(refs(find('tides')), []);
  assert.deepEqual(refs(find('reaching')), []);
  assert.deepEqual(refs(find('reaches')), ['notes/tide.md']);
});

test('R-7: matched_terms is exactly the query terms of each record, with their fields', t => {
  const {find} = base(t, RECORDS);
  const result = find('identidad records exportado tide manual caducidad');
  assert.equal(result.outcome, 'matches');
  assert.equal(result.required_matches, 2);
  const byRef = Object.fromEntries(result.hits.map((hit: Json) => [hit.source_ref, matched(hit)]));
  assert.deepEqual(byRef, {
    'manual/backup.md': {exportado: ['body'], manual: ['title']},
    'manual/revocation.md': {records: ['title', 'body'], manual: ['title']},
    'manual/identity.md': {identidad: ['title', 'body'], manual: ['title'], caducidad: ['title']},
  });
  for (const hit of result.hits) {
    assert.deepEqual(Object.keys(hit), ['record_id', 'version', 'source_ref', 'observed_at', 'matched_terms']);
  }
});

test('title weighs more than body, ties go to the newest, and the floor applies before limit', t => {
  const {find} = base(t, [
    ['doc:body', 'Otro asunto\nfaro faro'],
    ['doc:title', 'Faro\nnada más que ver'],
    ['doc:twin-old', 'Igual\nmuelle'],
    ['doc:twin-new', 'Igual\nmuelle'],
  ]);
  assert.deepEqual(refs(find('faro')), ['doc:title', 'doc:body']);
  assert.deepEqual(refs(find('muelle')), ['doc:twin-new', 'doc:twin-old']);
  const limited = find('muelle', 1);
  assert.deepEqual([refs(limited), limited.truncated], [['doc:twin-new'], true]);
  // Records under the floor do not count towards truncation.
  const floored = find('faro ver horizonte muralla', 1);
  assert.deepEqual([refs(floored), floored.truncated, floored.required_matches], [['doc:title'], false, 2]);
});

test('R-8: FTS5 operators, quotes and NUL are text or INVALID_INPUT, never a syntax error', t => {
  const {find} = base(t, RECORDS);
  for (const query of ['"tide', 'tide AND (harbor', 'NEAR(tide harbor, 2)', 'title:tide OR body:x*', '^tide*',
    '{title body} : tide', "tide' ; DROP TABLE records; --", '- tide + ,', 'NOT NOT', '"""', '***', 'ｔｉｄｅ 港']) {
    const result = find(query);
    assert.ok(['matches', 'nothing_relevant', 'no_searchable_terms'].includes(result.outcome), query);
  }
  assert.equal(find('title:tide').terms.join(), 'title,tide');
  for (const query of ['ti\u0000de', '', '   ', 'a'.repeat(1025), '\ud800']) {
    assert.throws(() => find(query), {code: 'INVALID_INPUT'});
  }
});

test('more than 16 searched terms is INVALID_INPUT; stopwords and repeats do not count', t => {
  const {find} = base(t, RECORDS);
  const sixteen = Array.from({length: 16}, (_, i) => `term${i}`).join(' ');
  assert.equal(find(`${sixteen} ${sixteen} the de`).terms.length, 16);
  assert.throws(() => find(`${sixteen} extra`), {code: 'INVALID_INPUT'});
  for (const limit of [0, 51, 1.5]) assert.throws(() => find('tide', limit), {code: 'INVALID_INPUT'});
});

test('the stopword lists are fixed files of plain normalized words', () => {
  for (const language of ['es', 'en']) {
    const words = readFileSync(new URL(`../src/stopwords/${language}.txt`, import.meta.url), 'utf8').split(/\s+/).filter(Boolean);
    assert.ok(words.length > 50, language);
    assert.equal(new Set(words).size, words.length, language);
    for (const word of words) assert.match(word, /^\p{Ll}+$/u);
  }
});

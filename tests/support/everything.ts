// A memory with something in every table that a copy carries: one scene for the tests that go over all of them. Invented data only.
import { record } from '../../src/review.ts';
import { save } from '../../src/control.ts';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { runAgenda } from '../../src/agenda.ts';
import { depends } from '../../src/dependencies_cli.ts';
import { runResearch } from '../../src/research.ts';
import { recordImport, runSources } from '../../src/sources.ts';
import * as validity from '../../src/validity.ts';
import { observeFields, type Store } from '../../src/store.ts';
import { named } from './named.ts';
import { observation, revocation, saved, scope } from './sc014.ts';
import { tidied } from './tidied.ts';

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

export function corrected(store: Store, key: string, old: string, text: string): string {
  return store.inBatch(scope, steps => {
    const {receipt} = steps.observe({...observeFields(observation(key, text)), replacing: {targets: [{record_id: old, expected_version: 1}], reason_code: 'outdated'}});
    steps.settle();
    return receipt.record_id;
  });
}

// The clock of the database that `everything` fills: an intention can only be put off once it asks for attention.
export const LATER = {clock: () => Date.now() + 3 * 86_400_000};

// `store` is opened with `LATER`, and `path` is its file.
export function everything(store: Store, path: string) {
  const note = (key: string, text = `texto inventado ${key}`) => saved(store, key, text, {project: 'faro'});
  const question = note('question', '¿por qué gotea el depósito inventado?');
  const {research_id} = runResearch(store, scope, 'open', {question_record_id: question, idempotency_key: 'open'}) as {research_id: string};
  const link = (key: string, fields: object) => runResearch(store, scope, 'link', {research_id, idempotency_key: key, ...fields}) as {claim_id: string};
  const support = note('support', 'la junta inventada está seca');
  // SC-035.
  store.inControls(db => save(db, scope.namespace, {id: 'control-1', question: 'una pregunta de control inventada', read: 'find',
    expected: [support], absent: [], principal: scope.principal, recorded_at: new Date().toISOString()}));
  const {claim_id} = link('h', {role: 'hypothesis', statement: 'la junta está rota', support: [{record_id: support, group: 'g'}]});
  link('f', {role: 'refutation', record_id: note('against', 'la junta aguanta la presión'), about: claim_id});
  runResearch(store, scope, 'reopen', {research_id, claim_id, record_id: note('proof', 'con frío la junta sí deja pasar agua'), idempotency_key: 'reopen'});
  store.execute(scope, 'claim_add', {statement: 'una afirmación inventada', statement_from: [support], idempotency_key: 'c'});
  const {agenda_id} = runAgenda(store, scope, 'add', {...observation('todo', 'cambiar la junta inventada'), type: 'commitment', match: 'all',
    conditions: [{on: 'date', at: ahead(1)}], expires_at: ahead(200)}) as {agenda_id: string};
  runAgenda(store, scope, 'defer', {agenda_id, until: ahead(50), idempotency_key: 'd'});
  runAgenda(store, scope, 'abandon', {agenda_id, reason_code: 'mistaken', idempotency_key: 'x'});
  const gone = note('gone', 'texto inventado que se retira');
  store.execute(scope, 'revoke', revocation('gone', gone));
  const old = note('uno');
  const current = corrected(store, 'bis', old, 'texto inventado uno, corregido');
  const {source_id} = runSources(store, scope, 'register', {domain: 'actas', resource: 'acta-1', state: 'received', content_sha256: sha('x'),
    idempotency_key: 's'}) as {source_id: string};
  runSources(store, scope, 'link', {source_id, revision: 1, notes: [{record_id: support, expected_version: 1}], idempotency_key: 'l'});
  depends(path, scope, 'add', {dependent_id: question, condition_id: support});
  const joined = tidied(store);
  named(store, question);
  const db = new DatabaseSync(path);
  try {
    validity.write(db, scope.namespace, support, {scope: {origin: 'A'}, use: 'person'});
    record(db, scope.namespace, support, {review_on: '2041-06-30'}, 'terminal');
    recordImport(db, scope.namespace, 'import:notas', [{resource: 'a.md', hash: sha('y'), state: 'partial', reason: 'secret', notes: [support],
      content: 'y', told: {secrets: [{line: 3, kind: 'contraseña en una dirección'}], flags: ['secret'], recognised: []}}]);
  } finally { db.close(); }
  return {question, research_id, support, claim_id, agenda_id, gone, old, current, source_id, ...joined};
}

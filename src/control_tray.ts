// SC-035: making, changing and deleting a control question is a proposal that waits for a yes. It waits in a table of the
// proposal store, apart from the proposals of notes, and nothing asks a question that waits. The yes is `cortex controles
// aceptar`; `cortex_control_propose` over MCP only leaves the proposal there.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { answersTo, LIMIT, MAX_QUESTIONS, type Question, READS, references, remove, save, standing, withdrawn } from './control.ts';
import { CortexError } from './errors.ts';
import { ProposalStore, proposalTtlFromEnv } from './proposal_store.ts';
import type { Scope } from './schema.ts';
import { bounded, object, Store } from './store.ts';

const MAX_PENDING = 50;
const SCHEMA = `CREATE TABLE IF NOT EXISTS control_drafts (
  id TEXT PRIMARY KEY, principal TEXT NOT NULL, namespace TEXT NOT NULL, payload TEXT NOT NULL,
  proposed_at TEXT NOT NULL, expires_at TEXT NOT NULL) STRICT;`;

export type Draft = {draft_id: string; action: 'save' | 'remove'; id: string; question: string; read: Question['read'];
  expected: string[]; absent: string[]; expires_at: string};

// The same file and checks as the proposals of notes. A decided or expired draft is deleted, text and all.
export function openTray(path: string, mainPath: string): DatabaseSync {
  const db = ProposalStore.open(path, {mainPath});
  try {
    db.exec(SCHEMA);
    db.prepare('DELETE FROM control_drafts WHERE expires_at<=?').run(new Date().toISOString());
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function drafts(tray: DatabaseSync, {principal, namespace}: Scope): Draft[] {
  return tray.prepare('SELECT id, payload, expires_at FROM control_drafts WHERE principal=? AND namespace=? ORDER BY rowid')
    .all(principal, namespace).map(row => ({draft_id: String(row.id), ...JSON.parse(String(row.payload)), expires_at: String(row.expires_at)}));
}

const INPUT = ['question', 'read', 'expect', 'absent', 'replaces', 'remove'];

// The notes a person names, checked as arguments.
function named(value: unknown, max: number): string[] {
  try { return references(value, max); } catch {
    throw new CortexError('INVALID_INPUT', `name at most ${max} notes, each once`);
  }
}

// A question as it would be kept. It is asked now, so it always comes from a real answer: what is expected is what came
// out, or a part of it the person names.
//
// SC-014 rule 5: a text that came in the call is never held against a stored one, or whoever proposes could test a guess
// at a text that is held back. So it inherits nothing from the question it replaces, and each call leaves its own draft.
export function propose(main: Store, tray: DatabaseSync, scope: Scope, input: unknown): Draft {
  const data = object(input);
  if (Object.keys(data).some(key => !INPUT.includes(key) && data[key] !== undefined) ||
      (data.remove !== undefined && typeof data.remove !== 'boolean')) throw new CortexError('INVALID_INPUT');
  const held = main.controlQuestions(scope.namespace);
  const before = data.replaces === undefined ? undefined : held.find(one => one.id === data.replaces);
  if (data.replaces !== undefined && !before) throw new CortexError('NOT_FOUND', 'there is no control question with that identifier');
  let body: Omit<Draft, 'draft_id' | 'expires_at'>;
  if (data.remove) {
    if (!before) throw new CortexError('INVALID_INPUT', 'name the question to delete');
    const {id, question, read, expected, absent} = before;
    body = {action: 'remove', id, question, read, expected, absent};
  } else {
    const question = data.question === undefined && before ? before.question : bounded(data.question, 1024);
    const read = data.read === undefined && before ? before.read : READS.find(name => name === data.read);
    if (!read) throw new CortexError('INVALID_INPUT', 'read has to be search or find');
    const stored = data.question === undefined && before !== undefined;
    // A stored text that says something withdrawn is not asked: what it brings out would be something to hold guesses against.
    const barred = stored && withdrawn(main, scope.namespace, [], [question]).texts.size > 0;
    const hits = barred ? before!.expected : answersTo(main, scope, {question, read});
    // An update expects what is left of what it expected, or what corrected it; with nothing left, what comes out now.
    const still = barred ? hits : stored && before!.read === read ?
      [...new Set(before!.expected.map(id => standing(main, scope, id).current ?? id))].filter(id => hits.includes(id)) : [];
    const expected = data.expect === undefined ? (still.length > 0 ? still : hits) : named(data.expect, LIMIT);
    if (expected.some(id => !hits.includes(id))) {
      throw new CortexError('INVALID_INPUT', barred ? 'that question can only expect notes that it expects already' :
        `a note to expect has to come out of that question now; these come out: ${hits.join(', ') || 'none'}`);
    }
    const absent = data.absent === undefined ? before?.absent ?? [] : named(data.absent, 2 * LIMIT);
    if (absent.some(id => expected.includes(id))) throw new CortexError('INVALID_INPUT', 'a note cannot be expected and not expected');
    if (expected.length + absent.length === 0) {
      throw new CortexError('INVALID_INPUT', 'nothing comes out of that question, so there is nothing to check. Nothing was proposed');
    }
    body = {action: 'save', id: before?.id ?? randomUUID(), question, read, expected, absent};
  }
  if (drafts(tray, scope).length >= MAX_PENDING) throw new CortexError('LIMIT_EXCEEDED');
  const now = Date.now();
  const draft = {draft_id: randomUUID(), ...body, expires_at: new Date(now + proposalTtlFromEnv()).toISOString()};
  tray.prepare('INSERT INTO control_drafts VALUES(?,?,?,?,?,?)').run(draft.draft_id, scope.principal, scope.namespace,
    JSON.stringify(body), new Date(now).toISOString(), draft.expires_at);
  return draft;
}

function waitingDraft(tray: DatabaseSync, scope: Scope, id: string): Draft {
  const draft = drafts(tray, scope).find(one => one.draft_id === id);
  if (!draft) throw new CortexError('NOT_FOUND', 'no proposal of a control question waits under that identifier');
  return draft;
}

const drop = (tray: DatabaseSync, id: string) => tray.prepare('DELETE FROM control_drafts WHERE id=?').run(id);

export function reject(tray: DatabaseSync, scope: Scope, id: string) {
  drop(tray, waitingDraft(tray, scope, id).draft_id);
  return {state: 'REJECTED', draft_id: id};
}

export function accept(main: Store, tray: DatabaseSync, scope: Scope, draftId: string) {
  const {namespace, principal} = scope;
  const draft = waitingDraft(tray, scope, draftId);
  const {action, id, question, read, expected, absent} = draft;
  if (action === 'save') {
    if (withdrawn(main, namespace, [], [question]).texts.size > 0) {
      throw new CortexError('WITHDRAWN_BEFORE', 'the question holds a text that was withdrawn. Nothing was saved: reject it');
    }
    if (expected.some(note => standing(main, scope, note).status !== 'current')) {
      throw new CortexError('STALE_VERSION', 'a note that the question expects is not in use any more. Nothing was saved: reject it and propose it again');
    }
  }
  main.inControls(db => {
    if (action === 'remove') return void remove(db, namespace, id);
    const count = Number(db.prepare('SELECT count(*) AS n FROM control_questions WHERE namespace=? AND id<>?').get(namespace, id)!.n);
    if (count >= MAX_QUESTIONS) throw new CortexError('LIMIT_EXCEEDED', `there are ${MAX_QUESTIONS} control questions already`);
    save(db, namespace, {id, question, read, expected, absent, principal, recorded_at: new Date().toISOString()});
  });
  drop(tray, draftId);
  return {state: 'ACCEPTED', draft_id: draftId, action, id};
}

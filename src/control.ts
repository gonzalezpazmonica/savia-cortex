// SC-035: the control questions of a person. A question, the read it is asked with, the notes that must come out and
// those that must not: references only, never a text of a note. Here are its table, how it is asked and how two askings
// are compared. It is loaded by src/schema.ts and src/store.ts, so it takes nothing of them but types.
//
// Asking is not a use of a note: whatever counts uses or writes down questions without an answer has to leave
// `answersTo` out.
import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import type { Scope } from './schema.ts';
import type { Store } from './store.ts';

export const SCHEMA = `
      -- SC-035: what a person asks to know that nothing was lost. No column holds text of a note.
      CREATE TABLE IF NOT EXISTS control_questions (
        namespace TEXT NOT NULL, id TEXT NOT NULL, question TEXT NOT NULL, read TEXT NOT NULL CHECK (read IN ('search','find')),
        expected TEXT NOT NULL, absent TEXT NOT NULL, principal TEXT NOT NULL, recorded_at TEXT NOT NULL,
        PRIMARY KEY(namespace, id)
      ) STRICT;
  `;
export const COLUMNS = ['id', 'question', 'read', 'expected', 'absent', 'principal', 'recorded_at'];

export const READS = ['search', 'find'] as const;
export type Question = {id: string; question: string; read: typeof READS[number]; expected: string[]; absent: string[];
  principal: string; recorded_at: string};
// How many notes of the answer are looked at.
export const LIMIT = 10;
export const MAX_QUESTIONS = 50;

function text(value: unknown, size: number): string {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || value.includes('\0') ||
      Buffer.byteLength(value, 'utf8') > size) throw new CortexError('INVALID_BUNDLE');
  return value;
}

export function references(value: unknown, max: number): string[] {
  if (!Array.isArray(value) || value.length > max) throw new CortexError('INVALID_BUNDLE');
  const ids = value.map(id => text(id, 128));
  if (new Set(ids).size !== ids.length) throw new CortexError('INVALID_BUNDLE');
  return ids;
}

// A question as a row or a copy says it, checked; `expected` and `absent` as lists.
export function questionFrom(value: Record<string, unknown>): Question {
  const read = READS.find(name => name === value.read);
  if (!read) throw new CortexError('INVALID_BUNDLE');
  return {id: text(value.id, 128), question: text(value.question, 1024), read, expected: references(value.expected, LIMIT),
    absent: references(value.absent, 2 * LIMIT), principal: text(value.principal, 128), recorded_at: text(value.recorded_at, 32)};
}

export const hasTable = (db: DatabaseSync) =>
  db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='control_questions'").get() !== undefined;

// Each row as it is kept, with the question it says, or none if it is not well formed (`cortex check` names it).
export function rows(db: DatabaseSync, namespace: string): Array<{id: string; question?: Question}> {
  if (!hasTable(db)) return [];
  return db.prepare(`SELECT ${COLUMNS.join()} FROM control_questions WHERE namespace=? ORDER BY rowid`).all(namespace).map(row => {
    try {
      return {id: String(row.id), question: questionFrom({...row, expected: JSON.parse(String(row.expected)), absent: JSON.parse(String(row.absent))})};
    } catch { return {id: String(row.id)}; }
  });
}
export const stored = (db: DatabaseSync, namespace: string): Question[] => rows(db, namespace).flatMap(row => row.question ?? []);

export const rowOf = (namespace: string, held: Question): string[] =>
  [namespace, held.id, held.question, held.read, JSON.stringify(held.expected), JSON.stringify(held.absent), held.principal, held.recorded_at];

// One question takes the place of the one with its identifier, and of one that asks the same in the same way.
export function save(db: DatabaseSync, namespace: string, held: Question) {
  db.prepare('DELETE FROM control_questions WHERE namespace=? AND (id=? OR (read=? AND question=?))').run(namespace, held.id, held.read, held.question);
  db.prepare('INSERT INTO control_questions VALUES(?,?,?,?,?,?,?,?)').run(...rowOf(namespace, held));
}

export const remove = (db: DatabaseSync, namespace: string, id: string) =>
  db.prepare('DELETE FROM control_questions WHERE namespace=? AND id=?').run(namespace, id);

// ── Asking ─────────────────────────────────────────────────────────────────

export function answersTo(store: Store, scope: Scope, {read, question}: Pick<Question, 'read' | 'question'>): string[] {
  const answer = store.reader(scope)[read]({query: question, limit: LIMIT}) as {hits: Array<{record_id: unknown}>};
  return answer.hits.map(hit => String(hit.record_id));
}

// How a note that does not come out stands.
export function standing(store: Store, scope: Scope, id: string): {status: string; current: string | null} {
  const [step] = store.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: [id]}]}).steps;
  const [found] = step.records as unknown as Array<{status: string; current?: string | null}>;
  return {status: found.status, current: found.current ?? null};
}

// Which of these notes and questions may not be told: without the key that says it, none of the texts.
export function withdrawn(store: Store, namespace: string, ids: string[], texts: string[]) {
  try { return store.withdrawnAmong(namespace, ids, texts); } catch (error) {
    if (!(error instanceof CortexError)) throw error;
    return {notes: new Set<string>(), texts: new Set(texts)};
  }
}

export type Left = {record_id: string; how: 'withdrawn' | 'set_aside' | 'replaced'; replaced_by?: string};
export type Outcome = 'same' | 'changed' | 'expected_left' | 'not_asked';
export type Result = {id: string; question: string | null; read: Question['read']; outcome: Outcome; missing: string[]; extra: string[]; left: Left[]};

// An expected note that does not come out because a person withdrew it or set it aside has not been lost. Nor has one
// that was corrected, while what corrected it comes out.
function one(store: Store, scope: Scope, held: Question): Omit<Result, 'id' | 'question' | 'read'> {
  let hits: string[];
  try { hits = answersTo(store, scope, held); } catch (error) {
    if (!(error instanceof CortexError)) throw error;
    return {outcome: 'not_asked', missing: [], extra: [], left: []};
  }
  const away = held.expected.filter(id => !hits.includes(id));
  const gone = withdrawn(store, scope.namespace, away, []).notes;
  const missing: string[] = [];
  const left: Left[] = [];
  for (const id of away) {
    const {status, current} = gone.has(id) ? {status: 'withdrawn', current: null} : standing(store, scope, id);
    if (status === 'withdrawn' || status === 'set_aside') left.push({record_id: id, how: status});
    else if (status === 'replaced' && current !== null && hits.includes(current)) left.push({record_id: id, how: status, replaced_by: current});
    else missing.push(id);
  }
  const extra = held.absent.filter(id => hits.includes(id));
  return {outcome: missing.length + extra.length > 0 ? 'changed' : left.length > 0 ? 'expected_left' : 'same', missing, extra, left};
}

export type Asked = {question: Question; result: Result};

// The questions of the memory asked now, or these ones.
export function ask(store: Store, scope: Scope, questions: Question[] = store.controlQuestions(scope.namespace)): Asked[] {
  if (questions.length === 0) return [];
  const barred = withdrawn(store, scope.namespace, [], questions.map(held => held.question)).texts;
  return questions.map(question => ({question, result: {id: question.id, question: barred.has(question.question) ? null : question.question,
    read: question.read, ...one(store, scope, question)}}));
}

const differs = ({outcome}: Pick<Result, 'outcome'>) => outcome === 'changed' || outcome === 'not_asked';

export function summary(asked: Asked[]) {
  return {total: asked.length, changed: asked.filter(({result}) => differs(result)).length, results: asked.map(({result}) => result)};
}

// ── Around an operation: before and after ──────────────────────────────────

export const keyOf = ({read, question}: Question) => JSON.stringify([read, question]);

export type Operation = 'restore' | 'restore-set' | 'join' | 'migrate';

export const notCompared = (operation: Operation) => ({warning: 'CONTROL_QUESTIONS', operation, compared: false,
  detail: 'no se pudo comparar las preguntas de control: la operación no terminó o no se pudieron hacer antes o después'});

// Every question that does not answer as expected now, or did not before, with how it answered before. `withheld` are the
// texts that another database taking part knows as withdrawn: the one being reported may not know it.
export function difference(operation: Operation, before: Asked[], after: Asked[], withheld = new Set<string>()) {
  const was = new Map(before.map(({question, result}) => [keyOf(question), result.outcome]));
  const {total, changed} = summary(after);
  const results = after.map(({question, result}) => ({...result, question: withheld.has(question.question) ? null : result.question,
    before: was.get(keyOf(question)) ?? null}))
    .filter(row => row.outcome !== 'same' || (row.before !== null && row.before !== 'same'));
  return {warning: 'CONTROL_QUESTIONS', operation, compared: true, total, changed, results};
}

export const report = (said: object) => process.stderr.write(JSON.stringify(said) + '\n');

// An open for writing that brings a database up to date: asked as it was and as it is left. The report names each
// question by its identifier only: the database may hold those of other namespaces. Gives what has to be called at the
// end, or nothing when there is no question.
export function aroundMigration(db: DatabaseSync, needed: boolean, open: () => Store): ((done: boolean) => void) | undefined {
  if (!needed || !hasTable(db)) return undefined;
  const namespaces = db.prepare('SELECT DISTINCT namespace FROM control_questions').all().map(row => String(row.namespace));
  if (namespaces.length === 0) return undefined;
  const asked = (): Asked[] => {
    const store = open();
    try {
      return namespaces.flatMap(namespace => ask(store, {principal: 'control', namespace})
        .map(row => ({...row, result: {...row.result, question: null}})));
    } finally { store.close(); }
  };
  let before: Asked[] | undefined;
  try { before = asked(); } catch { /* said at the end */ }
  return done => {
    try {
      if (done && before) return void report(difference('migrate', before, asked()));
    } catch { /* said below */ }
    report(notCompared('migrate'));
  };
}

// A restore is over an empty database, so what there was to compare with is the database the person names: the one they
// put aside, or lost and found. Its questions are asked of it first and of the restored one after, with those of the
// copy. Without it the questions of the copy are asked of what came back. `carried` says how many the copy has.
// A comparison that was made is written here; that it could not be is given back, for whoever reports the failure.
export function aroundRestore(operation: 'restore' | 'restore-set', scope: Scope, previous: string | undefined, restored: () => Store,
  open: (path: string) => Store, carried = 0): (done: boolean) => ReturnType<typeof notCompared> | undefined {
  let before: Asked[] | undefined = [];
  if (previous !== undefined) {
    if (!existsSync(previous)) throw new CortexError('INVALID_INPUT', 'there is no database at the path to compare with. Nothing was restored');
    try {
      const store = open(previous);
      try { before = ask(store, scope); } finally { store.close(); }
    } catch { before = undefined; }
  }
  let said = false;
  return done => {
    // The command may still fail after the report: it is said once.
    if (said) return undefined;
    said = true;
    try {
      if (done && before) {
        const store = restored();
        try {
          const asked = new Set(before.map(({question}) => keyOf(question)));
          const own = store.controlQuestions(scope.namespace);
          const all = [...before.map(({question}) => question), ...own.filter(held => !asked.has(keyOf(held)))];
          // Asked of the database to compare with too for those it does not have: its ledger may know their texts.
          let withheld = new Set<string>();
          if (previous !== undefined) {
            const other = open(previous);
            try { withheld = withdrawn(other, scope.namespace, [], all.map(held => held.question)).texts; } finally { other.close(); }
          }
          if (all.length > 0) report(difference(operation, before, ask(store, scope, all), withheld));
        } finally { store.close(); }
        return undefined;
      }
    } catch { /* said below */ }
    return previous !== undefined || carried > 0 ? notCompared(operation) : undefined;
  };
}

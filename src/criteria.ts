// SC-029: a criterion, a decision of the person kept as a rule. What it may say is closed: which class of tidy proposals, under which
// conditions that a program can check, and one of the actions of the tidy that can be undone. Its text is written here from
// the rule, so that what the person approves is what it does. This file is the rule, its text and its rows; which proposals it
// resolves is in src/criteria_tray.ts.
import type { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';
import { bounded, CRITERION_ACTIONS, type Door, DOORS, integer, object, type Scope, sha, timestamp } from './schema.ts';

export type Action = typeof CRITERION_ACTIONS[number];
// What a criterion can cover. `reason` is the only one of its kind that a program can check again from the texts.
export const CLASSES = {
  repeated: {reason: 'same_text', actions: ['keep_newest', 'keep_oldest']},
  similar: {reason: 'spacing_or_accents', actions: ['keep_newest', 'keep_oldest']},
  past_date: {reason: 'date_passed', actions: ['set_aside']},
} as const satisfies Record<string, {reason: string; actions: readonly Action[]}>;
export type Class = keyof typeof CLASSES;
export const CLASS_NAMES = Object.keys(CLASSES) as Class[];

// What is asked every time, whatever the criteria say. Closed, with one test for each.
export const NEVER = ['withdraw', 'send_out', 'accept_new_source', 'create_criterion', 'change_criterion'] as const;

// A condition that is not there is not asked for. `project` null is the notes that have none.
export type Rule = {kind: Class; action: Action; project?: string | null; source_ref?: string; older_than_days?: number};
const RULE_KEYS = ['kind', 'action', 'project', 'source_ref', 'older_than_days'];
const MAX_DAYS = 36_500;
// What would let a name pass for another part of the sentence, or not be seen in it.
const UNCLEAR = /[«»\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;

function named(value: unknown, size: number): string {
  const name = bounded(value, size);
  if (UNCLEAR.test(name)) throw new CortexError('INVALID_INPUT');
  return name;
}

// The rule in its one form, or a refusal: anything outside the closed list is not a rule.
export function ruleFrom(value: unknown): Rule {
  const data = object(value);
  if (NEVER.some(action => action === data.action)) {
    throw new CortexError('NOT_DELEGABLE', 'no criterion can cover this: it is asked every time');
  }
  const kind = CLASS_NAMES.find(name => name === data.kind);
  const action = kind && CLASSES[kind].actions.find(name => name === data.action);
  if (kind === undefined || action === undefined || Object.keys(data).some(key => !RULE_KEYS.includes(key))) throw new CortexError('INVALID_INPUT');
  return {kind, action, ...(data.project !== undefined && {project: data.project === null ? null : named(data.project, 128)}),
    ...(data.source_ref !== undefined && {source_ref: named(data.source_ref, 1024)}),
    ...(data.older_than_days !== undefined && {older_than_days: integer(data.older_than_days, 1, MAX_DAYS)})};
}

export const sameRule = (a: Rule, b: Rule) => JSON.stringify(a) === JSON.stringify(b);

// The rule in plain words: every condition is said, and also that there is none about the project.
export function textOf({kind, action, project, source_ref, older_than_days: days}: Rule): string {
  const one = kind === 'past_date';
  const conditions = [
    {repeated: 'dos notas dicen lo mismo palabra por palabra', similar: 'dos notas solo se diferencian en espacios, mayúsculas o acentos',
      past_date: 'una nota habla de una fecha que ya pasó'}[kind],
    project === undefined ? (one ? 'tiene cualquier proyecto o ninguno' : 'tienen el mismo proyecto o ninguno') :
      project === null ? (one ? 'no tiene proyecto' : 'no tienen proyecto') : `${one ? 'es' : 'son'} del proyecto «${project}»`,
    ...(source_ref === undefined ? [] : [`${one ? 'su' : 'el'} origen ${one ? '' : 'de las dos '}es «${source_ref}»`]),
    ...(days === undefined ? [] : [`${one ? 'se guardó' : 'se guardaron'} hace más de ${days === 1 ? '1 día' : `${days} días`}`]),
  ];
  const does = {keep_newest: 'quédate con la que se guardó la última y pasa la otra a su historia',
    keep_oldest: 'quédate con la que se guardó la primera y pasa la otra a su historia', set_aside: 'apártala'}[action];
  return `Si ${conditions.slice(0, -1).join(', ')} y ${conditions.at(-1)}, ${does} sin preguntarme.`;
}

// Of the exact text and what it does: a row that does not fit it is not a criterion the person approved.
export const sealOf = (text: string, rule: Rule) => sha({criterion: 1, text, rule});

export type State = 'active' | 'paused' | 'revoked';
const STATES: readonly State[] = ['active', 'paused', 'revoked'];
export type Criterion = {criterion_id: string; principal: string; text: string; rule: Rule; hash: string; state: State; via: Door;
  approved_at: string; changed_at: string};

// How many equal answers make Cortex propose a criterion, and how many of its applications undone stop it. Each person sets
// them in the environment of their own installation.
export function limitsFromEnv(env: Record<string, string | undefined> = process.env): {suggestAfter: number; stopAfter: number} {
  const read = (name: string, usual: number) => {
    const raw = env[name];
    if (raw === undefined) return usual;
    if (!/^[1-9]\d?$/.test(raw)) throw new CortexError('INVALID_INPUT', `${name} has to be a number from 1 to 99`);
    return Number(raw);
  };
  // One answer is not a habit.
  return {suggestAfter: Math.max(2, read('CORTEX_CRITERIA_SUGGEST_AFTER', 3)), stopAfter: read('CORTEX_CRITERIA_STOP_AFTER', 2)};
}

// One as it is stored or copied; anything that does not fit is refused.
function criterionFrom(value: unknown): Criterion {
  const data = object(value);
  const keys = ['criterion_id', 'principal', 'text', 'rule', 'hash', 'state', 'via', 'approved_at', 'changed_at'];
  const [state, via] = [STATES.find(name => name === data.state), DOORS.find(name => name === data.via)];
  if (Object.keys(data).some(key => !keys.includes(key)) || state === undefined || via === undefined) throw new CortexError('INVALID_INPUT');
  const criterion = {criterion_id: bounded(data.criterion_id, 128), principal: bounded(data.principal, 128), text: bounded(data.text, 8192),
    rule: ruleFrom(data.rule), hash: bounded(data.hash, 64), state, via, approved_at: timestamp(data.approved_at), changed_at: timestamp(data.changed_at)};
  if (criterion.hash !== sealOf(criterion.text, criterion.rule)) throw new CortexError('INVALID_INPUT');
  return criterion;
}

// Those of a namespace, the first approved first. A row that somebody wrote by hand and does not fit is not one.
export function stored(db: DatabaseSync, namespace: string, principal?: string): Criterion[] {
  // A reader may meet a database made before them.
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='criteria'").get()) return [];
  return db.prepare(`SELECT id AS criterion_id, principal, text, rule, hash, state, via, approved_at, changed_at FROM criteria
    WHERE namespace=? ORDER BY approved_at, rowid`).all(namespace).flatMap(row => {
    try { return [criterionFrom({...row, rule: JSON.parse(String(row.rule))})]; } catch { return []; }
  }).filter(row => principal === undefined || row.principal === principal);
}

export function insert(db: DatabaseSync, namespace: string, c: Criterion) {
  db.prepare('INSERT INTO criteria VALUES(?,?,?,?,?,?,?,?,?,?,0)').run(namespace, c.criterion_id, c.principal, c.text, JSON.stringify(c.rule), c.hash,
    c.state, c.via, c.approved_at, c.changed_at);
}

// The names of a rule, which are the only words of it that Cortex did not write.
export const wordsOf = ({project, source_ref}: Rule) => [project, source_ref].filter(name => typeof name === 'string');

// Those of a copy. The seal of each one is checked, so its rule is the one its text says.
export function fromCopy(value: unknown): Criterion[] {
  if (!Array.isArray(value) || value.length === 0) throw new CortexError('INVALID_INPUT');
  const found = value.map(criterionFrom);
  if (new Set(found.map(c => c.criterion_id)).size !== found.length) throw new CortexError('INVALID_INPUT');
  return found;
}

// What a criterion did: the card, when, with which notes and whether the person undid it.
export type Use = {proposal_id: string; at: string; kept: string | null; left: string[]; undone: boolean};

export function usesOf(db: DatabaseSync, scope: Scope): Map<string, Use[]> {
  const uses = new Map<string, Use[]>();
  const rows = db.prepare(`SELECT r.request_key AS id, r.response, EXISTS (SELECT 1 FROM receipts u WHERE u.principal=r.principal AND
      u.namespace=r.namespace AND u.operation='tidy_undo' AND u.request_key=r.request_key) AS undone
    FROM receipts r WHERE r.principal=? AND r.namespace=? AND r.operation='tidy' AND json_extract(r.response,'$.criterion') IS NOT NULL
    ORDER BY r.rowid`).all(scope.principal, scope.namespace);
  for (const row of rows) {
    const {criterion, at, kept, left} = JSON.parse(String(row.response)) as Omit<Use, 'proposal_id' | 'undone'> & {criterion: string};
    uses.set(criterion, [...uses.get(criterion) ?? [], {proposal_id: String(row.id), at, kept, left, undone: row.undone === 1}]);
  }
  return uses;
}

// `cortex depends`, SC-007 annex A7: a person declares that a note or a claim is only in force while another one is, takes
// that away, and asks what rests on what. No MCP tool imports this. No command here creates a database.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { MISSING, safeJson } from './claims_cli.ts';
import { GROUP, MAX_CONDITIONS, put, reaches, take } from './dependencies.ts';
import { CortexError, databaseError } from './errors.ts';
import { UNKNOWN } from './explain.ts';
import { isReplaced, replacedBy } from './history.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import { keptNotes, type Reader } from './reads.ts';
import { RESTORE_WAIT_MS, waitForRestore } from './restore_lock.ts';
import { bounded, type Dict, type Scope } from './schema.ts';
import { BUSY_TIMEOUT_MS, Store } from './store.ts';

export const DEPENDS_USAGE = `Usage: cortex depends add <scope.json> <database> <id> <condition_id> [--group <name>] [--json]
       cortex depends remove <scope.json> <database> <id> <condition_id> [--json]
       cortex depends list <scope.json> <database> <id> [--json]
`;

const VERBS = ['add', 'remove', 'list'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; id: string; condition: string; group?: string; json: boolean};

function parse(argv: string[]): Args | undefined {
  const positional: string[] = [];
  let json = false, group: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' && !json) json = true;
    else if (argv[i] === '--group' && group === undefined && i + 1 < argv.length) group = argv[++i];
    else if (argv[i].startsWith('--')) return undefined;
    else positional.push(argv[i]);
  }
  const [name, scopePath, database, id, condition] = positional;
  const verb = VERBS.find(value => value === name);
  if (!verb || positional.length !== (verb === 'list' ? 4 : 5) || positional.some(value => !value) ||
      (group !== undefined && verb !== 'add')) return undefined;
  return {verb, scopePath, database, id, condition, group, json};
}

// One transaction of its own. A withdrawal holds the write lock from its ledger line to its commit, so what is looked at
// here is what there is when the link is written.
function writing<T>(database: string, apply: (db: DatabaseSync) => T): T {
  waitForRestore(database, RESTORE_WAIT_MS);
  const db = new DatabaseSync(database);
  try {
    db.exec(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS}`);
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = apply(db);
      db.exec('COMMIT');
      return value;
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* the original error is the one to report */ }
      throw error;
    }
  } finally {
    db.close();
  }
}

// What is there under these identifiers: a note that has not left, at its version, or a claim. What does not exist and what
// is of another namespace are refused alike, before anything else is said.
function versions(db: DatabaseSync, namespace: string, named: ReadonlySet<string>, ids: string[]): number[] {
  const kept = keptNotes(db, namespace, named);
  const record = db.prepare('SELECT 1 FROM records WHERE namespace=? AND id=?');
  const here = db.prepare(`SELECT version FROM records WHERE namespace=? AND id=? AND ${kept.sql}`);
  const isNote = ids.map(id => record.get(namespace, id) !== undefined);
  if (ids.some((id, i) => !isNote[i] && !claims.claimRow(db, namespace, id))) throw new CortexError('NOT_FOUND');
  return ids.map((id, i) => {
    if (!isNote[i]) return 1;
    const row = here.get(namespace, id, ...kept.bind);
    if (row) return Number(row.version);
    if (!named.has(id) && isReplaced(db, namespace, id)) {
      throw new CortexError('STALE_VERSION', 'REPLACED: one of them was corrected. Nothing was written. Use the note that ' +
        'replaced it: cortex depends list gives its identifier in "current"');
    }
    throw new CortexError('ALREADY_REVOKED');
  });
}

function add(database: string, store: Store, namespace: string, id: string, condition: string, group?: string): string[] {
  if (group !== undefined && (!GROUP.test(group) || group === UNKNOWN)) {
    throw new CortexError('INVALID_INPUT', 'GROUP_NAME: a group is a name of 1 to 64 of A-Z a-z 0-9 . _ : - and not «unknown». Nothing was written');
  }
  if (id === condition) throw new CortexError('INVALID_INPUT', 'SELF: nothing rests on itself. Nothing was written');
  return writing(database, db => {
    const named = new Set(store.checkLedger(namespace));
    const [, condition_version] = versions(db, namespace, named, [id, condition]);
    const {links} = claims.conditions(db, namespace, named);
    const sources = (name: string) => claims.claimRow(db, namespace, name) === undefined ? [] :
      [...claims.refsOf(db, namespace, name).map(ref => ref.record_id), ...claims.statementSources(db, namespace, name)];
    if (reaches(links, condition, id, sources)) {
      throw new CortexError('INVALID_INPUT', 'CIRCLE: the condition already rests on it. Nothing was written');
    }
    const own = links.filter(link => link.dependent_id === id);
    const held = own.find(link => link.condition_id === condition);
    // Linked with a new version, it no longer waits for the old ones.
    const before = new Set(replacedBy(db, namespace, [condition]));
    const old = own.filter(link => before.has(link.condition_id));
    const groups = new Set((held ? [held] : old).map(link => link.group_id));
    const group_id = group ?? (groups.size === 1 ? [...groups][0] : null);
    if (held && held.group_id === group_id && old.length === 0) return [];
    if (own.length - old.length + (held ? 0 : 1) > MAX_CONDITIONS) throw new CortexError('LIMIT_EXCEEDED');
    for (const link of old) take(db, namespace, id, link.condition_id);
    put(db, namespace, {dependent_id: id, condition_id: condition, condition_version, group_id, recorded_at: new Date().toISOString()});
    return old.map(link => link.condition_id);
  });
}

// Also for a condition that left, which is when it is needed.
function remove(database: string, store: Store, namespace: string, id: string, condition: string) {
  writing(database, db => {
    versions(db, namespace, new Set(store.checkLedger(namespace)), [id]);
    if (!take(db, namespace, id, condition)) throw new CortexError('NOT_FOUND');
  });
}

type Depends = ReturnType<Reader['depends']>;
type Reply = {depends: Depends; relinked?: string[]};

// One command on a database that is there. `tell` gets what the store has to say besides the reply, whatever happens.
export function depends(database: string, {namespace, principal}: Scope, verb: Verb, input: Dict, tell: (store: Store) => void = () => {}): Reply {
  const id = bounded(verb === 'list' ? input.id : input.dependent_id, 128);
  const condition = verb === 'list' ? '' : bounded(input.condition_id, 128);
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const store = new Store(database, verb === 'list');
  try {
    const relinked = verb === 'add' ? add(database, store, namespace, id, condition, input.group as string | undefined) : undefined;
    if (verb === 'remove') remove(database, store, namespace, id, condition);
    return {...(relinked && {relinked}), depends: store.reader({namespace, principal}).depends({id})};
  } catch (error) {
    throw databaseError(error);
  } finally {
    tell(store);
    store.close();
  }
}

const shown = (value: string) => visible(value, true).shown;
const KINDS = {note: 'nota', claim: 'afirmación'};
const STATUS = {
  conditions_met: 'lo que necesita se cumple', condition_not_met: 'guardada, pero no se presenta como vigente',
  withdrawn: 'retirada', replaced: 'corregida por otra', set_aside: 'apartada',
};

function describe({depends: said, relinked = []}: Reply): string {
  const group = (name: string | null) => name === null ? '' : `, alternativa del grupo ${shown(name)}`;
  const gone = said.status === 'withdrawn' || said.status === 'replaced' || said.status === 'set_aside';
  const missing = (said.conditions_not_met ?? []).filter(item => item.reason === 'not_accredited').length > 0;
  return [`${KINDS[said.kind as keyof typeof KINDS]} ${shown(said.id)}: ${STATUS[said.status]}.`,
    ...(said.current === null ? [] : [`Ahora es ${shown(said.current)}.`]),
    ...relinked.map(id => `Ya no espera a la versión anterior ${shown(id)}.`),
    ...(gone ? [] : ['Solo vale mientras valga:', ...(said.conditions.length === 0 ? ['- nada declarado'] : said.conditions.map(item =>
      `- ${KINDS[item.kind as keyof typeof KINDS]} ${shown(item.condition_id)}${group(item.group)}: ` +
      (item.reason === null ? 'se cumple' : `no se cumple, ${MISSING[item.reason]}`) +
      (item.current === null ? '' : `; ahora es ${shown(item.current)}, y hay que enlazar con ella`)))]),
    ...(missing ? [`No se da por cumplida: ${MISSING.not_accredited}.`] : []),
    ...(said.waiting === undefined ? [] : ['Dependen de una versión anterior, y hay que enlazarlas con esta:',
      ...said.waiting.map(item => `- ${KINDS[item.kind as keyof typeof KINDS]} ${shown(item.id)}${group(item.group)}: ` +
        `enlazada con ${shown(item.condition_id)}`)]),
    ...(said.dependents.length === 0 && said.waiting !== undefined ? ['Los enlaces no viajan en una copia exportada.'] :
      said.dependents.length === 0 ? ['Nadie declaró que algo guardado dependa de ella. Eso no dice que nada dependa.',
      'Los enlaces no viajan en una copia exportada.'] :
      ['Dependen de ella:', ...said.dependents.map(item => `- ${KINDS[item.kind as keyof typeof KINDS]} ${shown(item.id)}${group(item.group)}: ` +
        (item.met ? 'vigente' : 'guardada, no se presenta como vigente'))]),
  ].join('\n') + '\n';
}

export function runDepends(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(DEPENDS_USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    const identity = loadIdentity(args.scopePath);
    if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
    const input = args.verb === 'list' ? {id: args.id} : {dependent_id: args.id, condition_id: args.condition, group: args.group};
    const reply = depends(args.database, identity.scope, args.verb, input, store => {
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      if (store.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
    });
    process.stdout.write(args.json ? safeJson({schema_version: 1, ...reply}) + '\n' : describe(reply));
  } catch (error) {
    const code = error instanceof CortexError ? error.code :
      error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
    const detail = error instanceof CortexError ? error.detail : undefined;
    process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail})}) + '\n');
    process.exitCode = 1;
  }
}

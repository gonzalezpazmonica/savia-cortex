// SC-006 annex A6: joining databases that already exist into one. Invented data only; every base has its own state
// directory, and the one of the environment must stay empty.
import { record } from '../src/review.ts';
import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runAgenda } from '../src/agenda.ts';
import * as bundle from '../src/bundle.ts';
import { ruleFrom } from '../src/criteria.ts';
import { depends } from '../src/dependencies_cli.ts';
import { withStateDir } from '../src/marks.ts';
import { runResearch } from '../src/research.ts';
import { TABLES } from '../src/schema.ts';
import { runSources } from '../src/sources.ts';
import { Store } from '../src/store.ts';

type Json = Record<string, any>;
type Door = 'form' | 'terminal' | 'direct' | 'unknown';
type Extra = {kind?: string; project?: string; source_ref?: string; observed_at?: string; door?: Door; despite?: string[]};
type Ended = {status: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string};
type Row = {id: string; text: string; source_ref: string; observed_at: string; recorded_at: string; kind: string | null;
  project: string | null; entered_via: string; principal: string | null};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NODE = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
const HOOK = pathToFileURL(join(ROOT, 'tests/support/accept_hook.ts')).href;
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function base(dir: string, name: string, namespace = name) {
  const home = join(dir, name);
  const database = join(home, 'cortex.sqlite');
  const state = join(home, 'state');
  const scopeFile = join(home, 'scope.json');
  const scope = {principal: `program-${name}`, namespace};
  if (!existsSync(home)) {
    mkdirSync(home);
    writeFileSync(scopeFile, JSON.stringify(scope));
  }
  const use = <T>(run: (store: Store) => T, readOnly = false): T => withStateDir(state, () => {
    const store = new Store(database, readOnly);
    try { return run(store); } finally { store.close(); }
  });
  if (!existsSync(database)) use(() => {});
  let n = 0;
  const provenance = (extra: Extra) => ({source_ref: extra.source_ref ?? `invented:${name}`, observed_at: extra.observed_at ?? '2026-12-20T09:00:00Z'});
  const save = (text: string, extra: Extra = {}): string => use(store => {
    const labels = {...(extra.kind && {kind: extra.kind}), ...(extra.project && {project: extra.project})};
    if (extra.door === undefined) {
      return (store.execute(scope, 'observe', {...provenance(extra), text, ...labels, idempotency_key: `k${++n}-${text}`,
        ...(extra.despite && {despite_withdrawal: extra.despite})}) as Json).record_id;
    }
    return store.acceptProposal(scope, `p${++n}`, {operation: 'observe', text, ...labels, provenance: provenance(extra)}, () => {}, [], true, extra.door).record_id;
  });
  const correct = (id: string, text: string, door: Door = 'terminal'): string => use(store => store.acceptProposal(scope, `c${++n}`,
    {operation: 'correct', record_id: id, expected_version: 1, text, change_reason: 'invented', reason_code: 'outdated', provenance: provenance({})},
    () => {}, [], true, door).record_id);
  const revoke = (id: string, version = 1) => use(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: version, reason: 'invented', idempotency_key: `r${++n}`}) as Json);
  const rows = () => {
    const db = new DatabaseSync(database, {readOnly: true});
    try { return db.prepare('SELECT * FROM records WHERE namespace=? ORDER BY id').all(namespace) as Json[]; } finally { db.close(); }
  };
  // The notes a reader is served, whole.
  const current = (): Row[] => use(store => store.joining(scope, side => side.notes.filter(note => note.state === 'current')
    .map(({id, text, source_ref, observed_at, recorded_at, kind, project, entered_via, principal}) =>
      ({id, text: text!, source_ref, observed_at, recorded_at, kind, project, entered_via, principal}))), true);
  const history = (id: string) => use(store => store.history(namespace, id), true);
  const search = (query: string): string[] =>
    use(store => (store.execute(scope, 'search', {query, limit: 50}) as Json).hits.map((hit: Json) => hit.record_id), true);
  const bytes = () => ['', '.withdrawn'].map(end => sha(readFileSync(database + end).toString('hex')))
    .concat(readdirSync(home, {recursive: true}).map(String).sort());
  const holds = (text: string) => {
    const db = new DatabaseSync(database, {readOnly: true});
    try {
      return ['records', 'superseded_texts'].some(table => db.prepare(`SELECT 1 FROM ${table} WHERE text=?`).get(text) !== undefined);
    } finally { db.close(); }
  };
  return {name, home, database, state, scopeFile, scope, key: join(state, 'withdrawal.key'), use, save, correct, revoke, rows, current,
    history, search, bytes, holds, args: [scopeFile, database, state]};
}
type Base = ReturnType<typeof base>;

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-join-'));
  const ambient = join(dir, 'ambient');
  const backups = join(dir, 'copies');
  mkdirSync(backups);
  t.after(() => {
    const leaked = existsSync(ambient);
    rmSync(dir, {recursive: true, force: true});
    assert.equal(leaked, false, 'something wrote in the state directory of the environment');
  });
  const env = {...process.env, CORTEX_STATE_DIR: ambient};
  const answersFile = (answers: Json) => {
    const file = join(dir, `answers-${sha(answers).slice(0, 12)}.json`);
    writeFileSync(file, JSON.stringify(answers));
    return file;
  };
  const argv = (command: string, to: Base, from: Base, answers: Json = {}, more: string[] = []) => [command, '--to', ...to.args,
    '--from', ...from.args, '--answers', answersFile(answers), '--json', ...more];
  const run = (args: string[], script = join(ROOT, 'scripts/join_stores.ts')): Ended => spawnSync(process.execPath, [...NODE, script, ...args],
    {encoding: 'utf8', env, timeout: HANG_MS, killSignal: 'SIGKILL', maxBuffer: 1 << 26});
  const ok = (ended: Ended): Json => {
    assert.equal(ended.status, 0, ended.stderr);
    return JSON.parse(ended.stdout);
  };
  const summary = (to: Base, from: Base, answers: Json = {}) => ok(run(argv('summary', to, from, answers)));
  const apply = (to: Base, from: Base, confirm: string, answers: Json = {}) =>
    run(argv('apply', to, from, answers, ['--confirm', confirm, '--backup', backups]));
  // What a person does: look, answer, look again and confirm.
  const joined = (to: Base, from: Base, choose: (choice: Json) => string | undefined = () => undefined) => {
    const first = summary(to, from);
    const answers = Object.fromEntries(first.choices.map((choice: Json) => [choice.choice, choose(choice)]).filter((pair: unknown[]) => pair[1] !== undefined));
    const second = summary(to, from, answers);
    return ok(apply(to, from, second.fingerprint, answers));
  };
  const settled = (to: Base, from: Base) => {
    const again = summary(to, from);
    assert.deepEqual([again.changes, again.needs_choice, again.choices, again.enter, again.enter_old_versions], [0, 0, [], [], []]);
    return again;
  };
  const fails = (ended: Ended, code: string, detail: RegExp) => {
    assert.equal(ended.status, 1, ended.stdout + ended.stderr);
    const error = JSON.parse(ended.stderr.trim().split('\n').at(-1)!);
    assert.equal(error.error, code, ended.stderr);
    assert.match(error.detail, detail);
    return error;
  };
  return {dir, backups, env, argv, run, ok, summary, apply, joined, settled, fails, base: (name: string, namespace?: string) => base(dir, name, namespace)};
}

const stopped = (to: Base, text: string) => assert.throws(() => to.save(text), {code: 'WITHDRAWN_BEFORE'});

test('C1: the summary counts and writes nothing, and what is confirmed is that summary', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  to.save('El faro inventado abre a las nueve');
  from.save('El faro inventado abre a las nueve');
  const enters = from.save('La barca inventada sale los lunes');
  const gone = 'El puente inventado cierra en enero';
  to.revoke(to.save(gone));
  const out = from.save(gone);
  const before = [to.bytes(), from.bytes()];
  const seen = w.summary(to, from);
  assert.deepEqual([seen.source.current, seen.enter, seen.already.length, seen.left_out.withdrawn_text_or_id, seen.needs_choice],
    [3, [enters], 1, [out], 0]);
  // For a person, without any text of a note.
  const plain = w.run(w.argv('summary', to, from).filter(arg => arg !== '--json'));
  assert.match(plain.stdout, /entran: 1.*\n.*ya estaban: 1\n.*no entran por estar retiradas: 1/);
  assert.doesNotMatch(plain.stdout + JSON.stringify(seen), /faro|barca|puente/);
  w.fails(w.apply(to, from, '0'.repeat(64)), 'JOIN_CHANGED', /Nothing was joined/);
  assert.deepEqual([to.bytes(), from.bytes()], before);
  assert.deepEqual(readdirSync(w.backups), []);
  // Any of the two changes in between.
  for (const side of [to, from]) {
    const {fingerprint} = w.summary(to, from);
    side.save(`Una nota inventada de ${side.name}`);
    const now = to.rows();
    w.fails(w.apply(to, from, fingerprint), 'JOIN_CHANGED', /Ask for the summary again/);
    assert.deepEqual(to.rows(), now);
  }
  const source = from.bytes();
  w.ok(w.apply(to, from, w.summary(to, from).fingerprint));
  assert.deepEqual(from.bytes(), source);
  assert.equal(to.current().filter(note => note.id === enters).length, 1);
});

test('C1: a change between the check and the write is also seen, under the write lock', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  from.save('La barca inventada sale los lunes');
  const copy = join(w.dir, 'copy.sqlite');
  copyFileSync(to.database, copy);
  from.use(source => source.joining(from.scope, side => {
    const {summary} = to.use(store => store.joinPlan(to.scope, side, {}), true);
    // In another namespace: the plan is the same, and the copy is no longer the database.
    withStateDir(to.state, () => {
      const other = new Store(to.database);
      other.execute({principal: 'x', namespace: 'other'}, 'observe', {source_ref: 'invented:x', observed_at: '2026-12-20T09:00:00Z', text: 'Otra', idempotency_key: 'x'});
      other.close();
    });
    assert.throws(() => to.use(store => store.join(to.scope, side, {}, summary.fingerprint, copy)), {code: 'JOIN_CHANGED'});
  }), true);
  assert.deepEqual(to.current(), []);
});

test('C2: a note enters once, whole, with its door, its identity and its history, and is found', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const first = from.save('El molino inventado muele trigo', {kind: 'fact', project: 'alfa', door: 'form', observed_at: '2026-01-02T03:04:05Z'});
  const second = from.correct(first, 'El molino inventado muele cebada');
  const third = from.correct(second, 'El molino inventado muele avena', 'form');
  const [note, versions] = [from.current(), from.history(third)];
  const done = w.joined(to, from);
  assert.deepEqual([done.enter, done.enter_old_versions], [[third], [first, second]]);
  assert.deepEqual(to.current(), note);
  assert.deepEqual(to.history(third), versions);
  assert.deepEqual(to.search('molino'), [third]);
  w.settled(to, from);
  // It is a note of this database now: withdrawing it takes its history.
  to.revoke(third);
  for (const {text} of versions) assert.equal(to.holds(text!), false);
});

test('C2: the same text is one note; the destination stands, or the source when the person says so', t => {
  for (const answer of ['destination', 'source']) {
    const w = workspace(t);
    const [to, from] = [w.base('main'), w.base('two')];
    const text = 'El reloj inventado atrasa cinco minutos';
    const mine = to.save(text, {kind: 'fact', door: 'terminal'});
    const old = from.save('El reloj inventado va bien', {kind: 'rule'});
    const theirs = from.correct(old, text);
    const [had, other] = [to.current()[0], from.current()[0]];
    const [choice] = w.summary(to, from).choices;
    assert.deepEqual([choice.kind, choice.source_id, choice.destination_id, choice.answer], ['other_fields', theirs, mine, 'destination']);
    assert.deepEqual(choice.fields.kind, {source: 'rule', destination: 'fact'});
    assert.ok(choice.fields.recorded_at);
    w.joined(to, from, () => answer);
    assert.deepEqual(to.current(), [answer === 'source' ? {...other, id: mine} : had]);
    // The history of the source is now that of the one note there is.
    assert.deepEqual(to.history(mine).map(version => [version.record_id, version.state]), [[old, 'replaced'], [mine, 'current']]);
    w.settled(to, from);
  }
});

// A database whose note `id` holds another text: the guards of the database do not let a command do it.
function rewrite(target: Base, id: string, text: string) {
  const db = new DatabaseSync(target.database);
  db.prepare('UPDATE records SET text=? WHERE id=?').run(text, id);
  db.close();
}

test('C2: one identifier with two texts stops the join and is named', t => {
  const w = workspace(t);
  const from = w.base('two');
  const id = from.save('La campana inventada suena a las ocho');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  rewrite(from, id, 'La campana inventada suena a las diez');
  const seen = w.summary(to, from);
  assert.deepEqual([seen.needs_choice, seen.choices[0].kind, seen.choices[0].source_id, seen.enter], [1, 'same_id_other_text', id, []]);
  const before = to.rows();
  w.fails(w.apply(to, from, seen.fingerprint), 'JOIN_NEEDS_CHOICE', /need a person to choose/);
  assert.deepEqual(to.rows(), before);
  const wrong = {[seen.choices[0].choice]: 'newest'};
  w.fails(w.run(w.argv('summary', to, from, wrong)), 'INVALID_INPUT', /takes destination or both/);
  w.joined(to, from, () => 'both');
  assert.deepEqual(to.current().map(note => note.text).sort(), ['La campana inventada suena a las diez', 'La campana inventada suena a las ocho']);
  w.settled(to, from);
});

test('C2: a note replaced in the source and current in the destination is for the person', t => {
  const w = workspace(t);
  const from = w.base('two');
  const id = from.save('El tren inventado pasa a las tres');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  const now = from.correct(id, 'El tren inventado pasa a las cuatro');
  const [choice] = w.summary(to, from).choices;
  assert.deepEqual([choice.kind, choice.destination_id, choice.replaced_by, choice.answer], ['replaced_in_source', id, now, null]);
  w.joined(to, from, () => 'replace');
  assert.deepEqual(to.current(), from.current());
  assert.deepEqual(to.history(now), from.history(now));
  assert.deepEqual(to.search('pasa a las tres'), []);
  w.settled(to, from);
});

// The two share a note that the source corrected, and whose text the source holds again as current.
function savedAgain(w: ReturnType<typeof workspace>, how: 'saved' | 'corrected') {
  const from = w.base('two');
  const [morning, afternoon] = ['Horario inventado de mañana', 'Horario inventado de tarde'];
  const shared = from.save(morning);
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  const later = from.correct(shared, afternoon);
  const again = how === 'saved' ? from.save(morning) : from.correct(later, morning);
  return {to, from, shared, later, again};
}

test('C2: a current note of the source is not taken as there because of a note that is going to be replaced', t => {
  for (const how of ['saved', 'corrected'] as const) {
    const w = workspace(t);
    const {to, from, shared, later, again} = savedAgain(w, how);
    const question = w.summary(to, from).choices.find((choice: Json) => choice.kind === 'replaced_in_source');
    assert.equal(question.destination_id, shared);
    const done = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'replace' : undefined);
    assert.deepEqual([done.already, done.enter.includes(again), done.similar], [[], true, []]);
    assert.deepEqual(to.current(), from.current());
    assert.deepEqual(to.history(again), from.history(again));
    assert.deepEqual(to.history(later), from.history(later));
    w.settled(to, from);
  }
});

test('C2: when the person keeps the note that the source replaced, its text is still one note', t => {
  const w = workspace(t);
  const {to, from, shared, later} = savedAgain(w, 'saved');
  const done = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'keep' : undefined);
  assert.deepEqual([done.enter, done.already.length], [[later], 1]);
  assert.deepEqual(to.current().map(note => note.id).sort(), [shared, later].sort());
  w.settled(to, from);
});

// The destination holds `text` as a note that derives from the one the source corrected.
function derivedInDestination(w: ReturnType<typeof workspace>, text: string) {
  const from = w.base('two');
  const shared = from.save('El vivero inventado abre los martes');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  const below = to.save(text);
  to.use(store => store.execute(to.scope, 'claim_add', {statement: 'Conclusión inventada', idempotency_key: 'claim',
    support: [{record_id: shared, group: 'g'}, {record_id: below, derived_from: shared}]}));
  return {to, from, shared, below};
}

test('C2: a note that leaves with the replaced one does not count as there either', t => {
  const w = workspace(t);
  const text = 'Resumen inventado del vivero';
  const {to, from, shared} = derivedInDestination(w, text);
  const now = from.correct(shared, 'El vivero inventado abre los jueves');
  const same = from.save(text);
  const done = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'replace' : undefined);
  assert.deepEqual([done.already, done.enter, done.left_out.withdrawn_text_or_id], [[], [now], [same]]);
  assert.deepEqual(to.current().map(note => note.id), [now]);
  assert.equal(to.holds(text), false);
  w.settled(to, from);
});

test('C2: a note is not replaced by one that would leave with it, and the summary says so', t => {
  const w = workspace(t);
  const text = 'El vivero inventado abre los jueves';
  const {to, from, shared, below} = derivedInDestination(w, text);
  from.correct(shared, text);
  const done = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'replace' : undefined);
  assert.deepEqual(done.not_replaced, [shared]);
  assert.deepEqual(to.current().map(note => note.id).sort(), [shared, below].sort());
  w.settled(to, from);
});

test('C2: a note that enters with the text of an old version of the destination is counted apart', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'El kiosco inventado vende sellos';
  const old = to.save(text);
  to.correct(old, 'El kiosco inventado vende mapas');
  const enters = from.save(text);
  assert.deepEqual(w.summary(to, from).old_in_destination, [{record_id: enters, replaced: [old]}]);
  const plain = w.run(w.argv('summary', to, from).filter(arg => arg !== '--json'));
  assert.match(plain.stdout, /texto que el destino ya sustituyó: 1\n/);
  assert.deepEqual(w.joined(to, from).enter, [enters]);
  w.settled(to, from);
});

test('C3: what either of them withdrew does not enter, by identifier or by text, current or old', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const secret = 'La clave inventada del almacén es azul';
  to.revoke(to.save(secret));
  const again = from.save(`  la CLAVE inventada del almacén   es azul `);
  // As an old version, with the one before it.
  const old = 'El almacén inventado tiene dos puertas';
  to.revoke(to.save(old));
  const zero = from.save('El almacén inventado tiene una puerta');
  const one = from.correct(zero, old);
  const two = from.correct(one, 'El almacén inventado tiene tres puertas');
  const done = w.joined(to, from);
  assert.deepEqual([done.enter, done.left_out.withdrawn_text_or_id, done.left_out.old_versions.sort()], [[two], [again], [zero, one].sort()]);
  for (const text of [secret, old]) assert.equal(to.holds(text), false);
  assert.deepEqual(to.history(two).map(version => version.record_id), [two]);
  w.settled(to, from);
});

test('C3: a note withdrawn in the destination without a mark does not come back by identifier or by its text', t => {
  const w = workspace(t);
  const from = w.base('two');
  const text = 'El pozo inventado está seco';
  const id = from.save(text);
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  const twin = from.save(text, {kind: 'fact'});
  to.revoke(id);
  writeFileSync(to.database + '.withdrawn', JSON.stringify({namespace: 'two', id}) + '\n');
  rmSync(to.state, {recursive: true});
  const done = w.joined(to, from);
  assert.deepEqual(done.left_out.withdrawn_text_or_id.sort(), [id, twin].sort());
  assert.deepEqual(to.current(), []);
});

test('C3: after joining, a text withdrawn in the source stops when it is saved again, in either mirror of the ledger', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const [mine, theirs] = ['El sello inventado es rojo', 'El sello inventado es verde'];
  to.revoke(to.save(mine));
  from.revoke(from.save(theirs));
  const keys = [to, from].map(side => readFileSync(side.key, 'utf8').trim());
  assert.notEqual(keys[0], keys[1]);
  w.joined(to, from);
  assert.deepEqual(readFileSync(to.key, 'utf8').trim().split('\n'), keys);
  for (const text of [mine, theirs]) stopped(to, text);
  // The ledger beside the database is lost: the mirror still knows both.
  rmSync(to.database + '.withdrawn');
  for (const text of [mine, theirs]) stopped(to, text);
  w.settled(to, from);
  // And from there to a third one, whose namespace is another.
  const last = w.base('three');
  w.joined(last, to);
  for (const text of [mine, theirs]) stopped(last, text);
});

test('C3: without the key of either database, or with another one, the join stops and says which', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  for (const side of [to, from]) side.revoke(side.save(`El candado inventado de ${side.name}`));
  from.save('El candado inventado es nuevo');
  const {fingerprint} = w.summary(to, from);
  for (const [side, role] of [[to, 'destination'], [from, 'source']] as const) {
    const key = readFileSync(side.key);
    const before = to.rows();
    rmSync(side.key);
    assert.equal(w.fails(w.run(w.argv('summary', to, from)), 'UNAVAILABLE', /^WITHDRAWAL_KEY_MISSING: /).database, role);
    assert.equal(w.fails(w.apply(to, from, fingerprint), 'UNAVAILABLE', /^WITHDRAWAL_KEY_MISSING: (?!.*--skip)/).database, role);
    writeFileSync(side.key, '0'.repeat(63) + '1\n', {mode: 0o600});
    assert.equal(w.fails(w.apply(to, from, fingerprint), 'UNAVAILABLE', /^WITHDRAWAL_KEY_CHANGED: /).database, role);
    writeFileSync(side.key, key, {mode: 0o600});
    assert.deepEqual(to.rows(), before);
  }
  rmSync(from.database + '.withdrawn');
  w.fails(w.run(w.argv('summary', to, from)), 'UNAVAILABLE', /JOIN_FILE_MISSING: the withdrawal ledger .* of the source/);
});

test('C3: a current note of the destination that the source withdrew is named, and the person decides', t => {
  for (const answer of ['keep', 'withdraw']) {
    const w = workspace(t);
    const from = w.base('two');
    const shared = from.save('La grúa inventada está rota');
    const to = w.base('main', 'two');
    copyFileSync(from.database, to.database);
    const text = 'La grúa inventada es amarilla';
    const mine = to.save(text);
    const other = from.save(text);
    from.revoke(shared);
    from.revoke(other);
    const seen = w.summary(to, from);
    assert.deepEqual(seen.choices.map((choice: Json) => [choice.kind, choice.destination_id, choice.withdrawn_ids, choice.answer]).sort(),
      [['withdrawn_in_source', shared, [shared], null], ['withdrawn_in_source', mine, [other], null]].sort());
    w.fails(w.apply(to, from, seen.fingerprint), 'JOIN_NEEDS_CHOICE', /choose/);
    assert.equal(to.current().length, 2);
    w.joined(to, from, () => answer);
    assert.deepEqual(to.current().map(note => note.id).sort(), answer === 'keep' ? [shared, mine].sort() : []);
    assert.equal(to.holds(text), answer === 'keep');
    stopped(to, 'La grúa inventada está rota');
    stopped(to, text);
    w.settled(to, from);
  }
});

test('C3: the question says how many derived notes would go too, and they go with it', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'La presa inventada tiene fugas';
  const [origin, below] = [to.save(text), to.save('Resumen inventado de la presa')];
  to.use(store => store.execute(to.scope, 'claim_add', {statement: 'Conclusión inventada', idempotency_key: 'claim',
    support: [{record_id: origin, group: 'g'}, {record_id: below, derived_from: origin}]}));
  from.revoke(from.save(text));
  const [choice] = w.summary(to, from).choices;
  assert.deepEqual([choice.destination_id, choice.also_withdraws], [origin, 1]);
  w.joined(to, from, () => 'withdraw');
  assert.deepEqual(to.current(), []);
  assert.equal(to.holds('Resumen inventado de la presa'), false);
  w.settled(to, from);
});

test('C3: a text that the source withdrew and saved again enters only if the person says so', t => {
  for (const answer of ['leave_out', 'enter']) {
    const w = workspace(t);
    const [to, from] = [w.base('main'), w.base('two')];
    const text = 'El toldo inventado es blanco';
    const gone = from.save(text);
    from.revoke(gone);
    const again = from.save(text, {despite: [gone]});
    const seen = w.summary(to, from);
    assert.deepEqual([seen.needs_choice, seen.choices[0].kind, seen.choices[0].source_id], [1, 'withdrawn_and_saved_again', again]);
    w.joined(to, from, () => answer);
    assert.deepEqual(to.current().map(note => note.id), answer === 'enter' ? [again] : []);
    stopped(to, text);
    w.settled(to, from);
  }
});

test('C4: of two equal notes that the source saved again, one enters, the other stays out, and nothing is asked later', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'El quiosco inventado es verde';
  const gone = from.save(text);
  from.revoke(gone);
  const enters = from.save(text, {kind: 'fact', despite: [gone]});
  const stays = from.save(text, {kind: 'rule', despite: [gone]});
  w.joined(to, from, choice => choice.source_id === enters ? 'enter' : 'leave_out');
  assert.deepEqual(to.current().map(note => note.id), [enters]);
  assert.deepEqual(w.settled(to, from).left_out.withdrawn_text_or_id, [stays]);
});

test('C4: when several equal notes of the source are one of the destination, only one gives its fields and nothing is asked later', t => {
  const w = workspace(t);
  const from = w.base('two');
  const text = 'El tranvía inventado tiene campana';
  const shared = from.save(text);
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  for (const kind of ['fact', 'rule']) from.save(text, {kind});
  const {choices} = w.summary(to, from);
  assert.deepEqual(choices.map((choice: Json) => [choice.kind, choice.destination_id]), [['other_fields', shared], ['other_fields', shared]]);
  const answers = Object.fromEntries(choices.map((choice: Json) => [choice.choice, 'source']));
  const seen = w.summary(to, from, answers);
  // The summary says which of the two it is.
  const [giver, ...others] = seen.choices.filter((choice: Json) => choice.answer === 'source');
  assert.deepEqual(others, []);
  w.ok(w.apply(to, from, seen.fingerprint, answers));
  assert.deepEqual(to.current().map(note => [note.id, note.kind]), [[shared, giver.fields.kind.source]]);
  w.settled(to, from);
});

test('C4: with several equal notes on both sides, a note is compared with the same one in a later join', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'La fuente inventada tiene peces';
  const first = to.save(text);
  to.save(text);
  const labelled = from.save(text, {kind: 'fact'});
  const plain = from.save(text);
  const seen = w.summary(to, from);
  assert.deepEqual(seen.choices.map((choice: Json) => [choice.source_id, choice.destination_id]).sort(), [[labelled, first], [plain, first]].sort());
  // Now `first` has other labels, and it is the second one that has those of `plain`.
  w.joined(to, from, choice => choice.source_id === labelled ? 'source' : 'destination');
  assert.deepEqual(to.current().map(note => note.kind).sort(), ['fact', null]);
  w.settled(to, from);
});

test('C4: an answer that another answer leaves without its question does not stop the join, and an unknown one does', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'La cantera inventada está cerrada';
  to.save(text, {kind: 'fact'});
  const gone = from.save(text);
  from.revoke(gone);
  from.save(text, {kind: 'rule', despite: [gone]});
  const {choices} = w.summary(to, from);
  assert.deepEqual(choices.map((choice: Json) => choice.kind).sort(), ['other_fields', 'withdrawn_in_source']);
  const answers = Object.fromEntries(choices.map((choice: Json) => [choice.choice, choice.kind === 'other_fields' ? 'source' : 'withdraw']));
  const unneeded = choices.find((choice: Json) => choice.kind === 'other_fields').choice;
  const seen = w.summary(to, from, answers);
  assert.deepEqual([seen.needs_choice, seen.answers_not_needed], [0, [unneeded]]);
  w.fails(w.run(w.argv('summary', to, from, {...answers, '0123456789abcdef': 'keep'})), 'INVALID_INPUT',
    /JOIN_ANSWER: nothing asks for "0123456789abcdef"\. Take it out of the answers file/);
  assert.equal(w.ok(w.apply(to, from, seen.fingerprint, answers)).joined, true);
  assert.deepEqual(to.current(), []);
  // The same command once more has nothing to do.
  assert.equal(w.ok(w.apply(to, from, seen.fingerprint, answers)).joined, false);
  w.settled(to, from);
});

test('a joined line of the ledger that is damaged stops writes, and an unknown reader still sees a withdrawal', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  from.revoke(from.save('El ancla inventada pesa'));
  w.joined(to, from);
  const line = readFileSync(to.database + '.withdrawn', 'utf8').trim();
  assert.deepEqual(Object.keys(JSON.parse(line)), ['namespace', 'id', 'mark', 'mark_namespace']);
  appendFileSync(to.database + '.withdrawn', JSON.stringify({...JSON.parse(line), id: 'another', mark_namespace: 7}) + '\n');
  assert.throws(() => to.save('Otra nota inventada'), {code: 'UNAVAILABLE'});
});

test('C4: the copy is the destination of before, and going back to it with the ledger of now is safe', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const kept = to.save('La noria inventada gira');
  const later = to.save('La noria inventada chirría');
  from.revoke(from.save('La noria inventada se vende'));
  const enters = from.save('La noria inventada es alta');
  const before = to.rows();
  const missing = w.run(w.argv('apply', to, from, {}, ['--confirm', '0'.repeat(64)]));
  assert.equal(missing.status, 2);
  const {fingerprint} = w.summary(to, from);
  const nowhere = w.run(w.argv('apply', to, from, {}, ['--confirm', fingerprint, '--backup', join(w.dir, 'not-there')]));
  assert.equal(nowhere.status, 1);
  assert.deepEqual(to.rows(), before);
  const {backup} = w.ok(w.apply(to, from, fingerprint));
  assert.deepEqual(readdirSync(w.backups).map(name => join(w.backups, name)), [backup]);
  to.revoke(later);
  // What the guide says: only the database file goes back.
  copyFileSync(join(backup, 'cortex.sqlite'), to.database);
  assert.deepEqual(to.rows(), before);
  assert.deepEqual(to.current().map(note => note.id), [kept]);
  stopped(to, 'La noria inventada se vende');
  // And joining again brings back what it had brought.
  assert.deepEqual(w.joined(to, from).enter, [enters]);
  assert.deepEqual(to.current().map(note => note.id).sort(), [kept, enters].sort());
});

// Cuts the same command at each of its steps and repeats it. `hidden` are the notes that the person chose to withdraw and
// those that leave with them, or with one that the person chose to replace: a withdrawal reaches the ledger before the database, so between the two they are already hidden, and nothing else is.
async function cutsEverywhere(w: ReturnType<typeof workspace>, to: Base, from: Base, answers: Json, hidden: string[], finished: (target: Base) => void) {
  const file = join(w.dir, 'cut-answers.json');
  writeFileSync(file, JSON.stringify(answers));
  const cutAt = async (step: number) => {
    const dir = join(w.dir, `cut-${step}`);
    for (const side of [to, from]) cpSync(side.home, join(dir, side.name), {recursive: true});
    const copies = join(dir, 'copies');
    mkdirSync(copies);
    const [target, source] = [to, from].map(side => base(dir, side.name, side.scope.namespace));
    const state = (without: string[] = []) => {
      const notes = target.current().filter(note => !without.includes(note.id));
      return sha([notes, notes.map(note => target.history(note.id))]);
    };
    const [before, half] = [state(), state(hidden)];
    const {fingerprint} = source.use(store => store.joining(source.scope, side =>
      target.use(other => other.joinPlan(target.scope, side, answers), true)), true).summary;
    const steps = join(dir, 'steps');
    const launch = (env: Record<string, string>) => new Promise<Ended>((resolve, reject) => {
      const child = spawn(process.execPath, [...NODE, '--import', HOOK, join(ROOT, 'scripts/join_stores.ts'), 'apply', '--to', ...target.args,
        '--from', ...source.args, '--answers', file, '--json', '--confirm', fingerprint, '--backup', copies],
      {env: {...w.env, ...env}, stdio: ['ignore', 'pipe', 'pipe'], timeout: HANG_MS, killSignal: 'SIGKILL'});
      let [stdout, stderr] = ['', ''];
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
      child.once('error', reject).once('close', (status, signal) => resolve({status, signal, stdout, stderr}));
    });
    const cut = await launch({CORTEX_STEPS: steps, ...(step > 0 && {CORTEX_KILL_AT: String(step)})});
    const found = state();
    if (step > 0) {
      assert.equal(cut.signal, 'SIGKILL', `step ${step}: ${cut.stderr}`);
      const again = await launch({});
      assert.equal(again.status, 0, `step ${step}: ${again.stderr}`);
    } else assert.equal(cut.status, 0, cut.stderr);
    const end = state();
    finished(target);
    w.settled(target, source);
    const count = readFileSync(steps, 'utf8').trim().split('\n').length;
    rmSync(dir, {recursive: true, force: true});
    return {before, half, found, end, count};
  };
  const whole = await cutAt(0);
  assert.notEqual(whole.before, whole.end);
  assert.ok(whole.count > 20, `only ${whole.count} steps`);
  const queue = Array.from({length: whole.count}, (_, index) => index + 1);
  const seen = {before: 0, half: 0, whole: 0};
  await Promise.all(Array.from({length: 4}, async () => {
    for (let step = queue.shift(); step !== undefined; step = queue.shift()) {
      const done = await cutAt(step);
      const at = done.found === whole.before ? 'before' : done.found === whole.end ? 'whole' :
        hidden.length > 0 && done.found === whole.half ? 'half' : undefined;
      assert.ok(at, `step ${step} left the destination halfway`);
      assert.equal(done.end, whole.end, `step ${step} did not finish`);
      seen[at]++;
    }
  }));
  assert.ok(seen.before > 0 && seen.whole > 0, JSON.stringify(seen));
  assert.equal(seen.half > 0, hidden.length > 0, JSON.stringify(seen));
}

test('C4: a cut at any step leaves the destination as before or whole, and the same command finishes', {timeout: HANG_MS}, async t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  to.save('El horno inventado calienta poco');
  to.revoke(to.save('El horno inventado sobra'));
  from.revoke(from.save('El horno inventado es viejo'));
  from.save('El horno inventado calienta poco', {kind: 'fact'});
  const first = from.save('El horno inventado cuece pan', {door: 'form'});
  from.correct(first, 'El horno inventado cuece tartas');
  await cutsEverywhere(w, to, from, {}, [], target =>
    assert.throws(() => target.save('El horno inventado es viejo'), {code: 'WITHDRAWN_BEFORE'}));
});

test('C4: with a withdrawal, a replacement and a note kept by choice, the same command also finishes after a cut at any step', {timeout: HANG_MS}, async t => {
  const w = workspace(t);
  const from = w.base('two');
  const [kept, moved] = ['La fragua inventada tiene fuelle', 'La fragua inventada abre de mañana'].map(text => from.save(text));
  const old = from.save('La fragua inventada tuvo un yunque');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  // The note to withdraw has an old version and a note derived from it.
  const gone = 'La fragua inventada tiene dos yunques';
  const leaves = to.correct(old, gone);
  const below = to.save('Resumen inventado de la fragua');
  to.use(store => store.execute(to.scope, 'claim_add', {statement: 'Conclusión inventada', idempotency_key: 'claim',
    support: [{record_id: leaves, group: 'g'}, {record_id: below, derived_from: leaves}]}));
  // From the note to replace derives another, which has an old version and one more note derived from it.
  const [firstPlan, plan, notice] = ['Horario inventado de la fragua', 'Horario inventado y corregido de la fragua', 'Aviso inventado de la fragua'];
  const planned = to.correct(to.save(firstPlan), plan);
  const noticed = to.save(notice);
  for (const [id, origin] of [[planned, moved], [noticed, planned]]) {
    to.use(store => store.execute(to.scope, 'claim_add', {statement: `Conclusión inventada sobre ${origin}`, idempotency_key: `claim-${id}`,
      support: [{record_id: origin, group: 'g'}, {record_id: id, derived_from: origin}]}));
  }
  from.revoke(kept);
  from.revoke(from.correct(old, gone));
  from.correct(moved, 'La fragua inventada abre de tarde');
  from.save('La fragua inventada abre de mañana');
  from.save('La fragua inventada es nueva');
  const answers: Json = {};
  const wanted: Json = {[kept]: 'keep', [old]: 'withdraw', [leaves]: 'withdraw', [moved]: 'replace'};
  for (const choice of w.summary(to, from).choices) {
    if (choice.kind !== 'other_fields') answers[choice.choice] = wanted[choice.destination_id];
  }
  assert.deepEqual(Object.values(answers).sort(), ['keep', 'replace', 'withdraw', 'withdraw']);
  await cutsEverywhere(w, to, from, answers, [leaves, below, planned, noticed], target => {
    for (const text of [gone, 'Resumen inventado de la fragua', 'La fragua inventada tuvo un yunque', firstPlan, plan, notice]) assert.equal(target.holds(text), false);
    assert.deepEqual(target.current().map(note => note.text).sort(), ['La fragua inventada abre de mañana', 'La fragua inventada abre de tarde',
      'La fragua inventada es nueva', 'La fragua inventada tiene fuelle']);
  });
});

test('C4: a cut withdrawal that the person chose is finished by the next summary', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'La veleta inventada apunta al sur';
  to.save(text);
  from.revoke(from.save(text));
  const [choice] = w.summary(to, from).choices;
  const answers = {[choice.choice]: 'withdraw'};
  const {fingerprint} = w.summary(to, from, answers);
  // The ledger has the line, and the change of the database was never committed.
  const cut = spawnSync(process.execPath, [...NODE, '--import', pathToFileURL(join(ROOT, 'tests/support/batch_hook.ts')).href,
    join(ROOT, 'scripts/join_stores.ts'), ...w.argv('apply', to, from, answers, ['--confirm', fingerprint, '--backup', w.backups])],
  {encoding: 'utf8', env: {...w.env, CORTEX_BATCH_HOOK: 'kill-before-commit'}, timeout: HANG_MS});
  assert.equal(cut.signal, 'SIGKILL', cut.stderr);
  assert.equal(to.holds(text), true);
  assert.deepEqual(to.current(), []);
  w.fails(w.apply(to, from, fingerprint), 'JOIN_CHANGED', /Ask for the summary again/);
  const seen = w.summary(to, from);
  assert.deepEqual([seen.needs_choice, seen.finish_withdrawals.length], [0, 1]);
  w.joined(to, from);
  assert.equal(to.holds(text), false);
  w.settled(to, from);
});

test('C4: after that cut, the same command with the same answers finishes, and so does a new summary with them', t => {
  for (const repeat of ['command', 'summary']) {
    const w = workspace(t);
    const [to, from] = [w.base('main'), w.base('two')];
    const text = 'La veleta inventada apunta al norte';
    to.save(text);
    from.revoke(from.save(text));
    const enters = from.save('La veleta inventada es de cobre');
    const answers = {[w.summary(to, from).choices[0].choice]: 'withdraw'};
    const {fingerprint} = w.summary(to, from, answers);
    const cut = spawnSync(process.execPath, [...NODE, '--import', pathToFileURL(join(ROOT, 'tests/support/batch_hook.ts')).href,
      join(ROOT, 'scripts/join_stores.ts'), ...w.argv('apply', to, from, answers, ['--confirm', fingerprint, '--backup', w.backups])],
    {encoding: 'utf8', env: {...w.env, CORTEX_BATCH_HOOK: 'kill-before-commit'}, timeout: HANG_MS});
    assert.equal(cut.signal, 'SIGKILL', cut.stderr);
    assert.deepEqual([to.holds(text), to.current()], [true, []]);
    const confirm = repeat === 'command' ? fingerprint : w.summary(to, from, answers).fingerprint;
    w.ok(w.apply(to, from, confirm, answers));
    assert.deepEqual([to.holds(text), to.current().map(note => note.id)], [false, [enters]]);
    w.settled(to, from);
  }
});

// The ledger has the lines of this join, and the change of the database was never committed.
function cutBeforeCommit(w: ReturnType<typeof workspace>, to: Base, from: Base, answers: Json, fingerprint: string) {
  const cut = spawnSync(process.execPath, [...NODE, '--import', pathToFileURL(join(ROOT, 'tests/support/batch_hook.ts')).href,
    join(ROOT, 'scripts/join_stores.ts'), ...w.argv('apply', to, from, answers, ['--confirm', fingerprint, '--backup', w.backups])],
  {encoding: 'utf8', env: {...w.env, CORTEX_BATCH_HOOK: 'kill-before-commit'}, timeout: HANG_MS});
  assert.equal(cut.signal, 'SIGKILL', cut.stderr);
}

test('C4: a cut replacement that takes derived notes is finished by the same command, and by a new summary that says the same', t => {
  for (const repeat of ['command', 'summary']) {
    const w = workspace(t);
    const text = 'Resumen inventado del vivero';
    const {to, from, shared} = derivedInDestination(w, text);
    const now = from.correct(shared, 'El vivero inventado abre los jueves');
    const answers = {[w.summary(to, from).choices[0].choice]: 'replace'};
    const seen = w.summary(to, from, answers);
    assert.deepEqual(seen.choices.map((choice: Json) => [choice.kind, choice.also_withdraws]), [['replaced_in_source', 1]]);
    cutBeforeCommit(w, to, from, answers, seen.fingerprint);
    // The derived note is hidden already, and nothing else changed.
    assert.deepEqual([to.holds(text), to.current().map(note => note.id)], [true, [shared]]);
    const after = w.summary(to, from, answers);
    assert.deepEqual([after.fingerprint, after.choices], [seen.fingerprint, seen.choices]);
    if (repeat === 'command') w.ok(w.apply(to, from, seen.fingerprint, answers));
    else w.joined(to, from, () => 'replace');
    assert.deepEqual([to.holds(text), to.current().map(note => note.id)], [false, [now]]);
    assert.deepEqual(to.history(now), from.history(now));
    w.settled(to, from);
  }
});

test('C4: the same holds for a note that entered an earlier join under another identifier', t => {
  const w = workspace(t);
  const from = w.base('two');
  const id = from.save('La campana inventada suena a las ocho');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  rewrite(from, id, 'La campana inventada suena a las diez');
  w.joined(to, from, () => 'both');
  const entered = to.current().find(note => note.id !== id)!.id;
  const text = 'Resumen inventado de la campana';
  const below = to.save(text);
  to.use(store => store.execute(to.scope, 'claim_add', {statement: 'Conclusión inventada', idempotency_key: 'claim',
    support: [{record_id: entered, group: 'g'}, {record_id: below, derived_from: entered}]}));
  const now = from.correct(id, 'La campana inventada suena a las once');
  const [choice, ...others] = w.summary(to, from).choices;
  assert.deepEqual([choice.kind, choice.destination_id, choice.also_withdraws, others], ['replaced_in_source', entered, 1, []]);
  const answers = {[choice.choice]: 'replace'};
  const {fingerprint} = w.summary(to, from, answers);
  cutBeforeCommit(w, to, from, answers, fingerprint);
  assert.equal(to.holds(text), true);
  w.ok(w.apply(to, from, fingerprint, answers));
  assert.deepEqual([to.holds(text), to.current().map(note => note.id).sort()], [false, [id, now].sort()]);
  w.settled(to, from);
});

test('C4: a note withdrawn before the join does not count as there because a replacement that is not done would have taken it', t => {
  const w = workspace(t);
  const text = 'El vivero inventado abre los jueves';
  const {to, from, shared, below} = derivedInDestination(w, text);
  const gone = 'Aviso inventado del vivero';
  const notice = to.save(gone);
  to.use(store => store.execute(to.scope, 'claim_add', {statement: 'Otra conclusión inventada', idempotency_key: 'claim-2',
    support: [{record_id: shared, group: 'g'}, {record_id: notice, derived_from: shared}]}));
  // A withdrawal that was cut: the ledger knows it and the database still holds the text.
  const copy = join(w.dir, 'before-revoke.sqlite');
  copyFileSync(to.database, copy);
  to.revoke(notice);
  copyFileSync(copy, to.database);
  from.correct(shared, text);
  const same = from.save(gone);
  const seen = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'replace' : undefined);
  assert.deepEqual([seen.not_replaced, seen.already.includes(same), seen.left_out.withdrawn_text_or_id], [[shared], false, [same]]);
  assert.deepEqual(to.current().map(note => note.id).sort(), [shared, below].sort());
  w.settled(to, from);
});

// Both have the key and a note that the source withdrew, and whose text the source saved again as `again`.
function sharedKey(w: ReturnType<typeof workspace>, text: string, again: string) {
  const from = w.base('two');
  const shared = from.save(text);
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  // The key is made with the first withdrawal, and the copy has it too.
  from.revoke(from.save('El invernadero inventado sobra'));
  mkdirSync(to.state, {recursive: true, mode: 0o700});
  copyFileSync(from.key, to.key);
  from.revoke(shared);
  return {to, from, shared, again: from.save(again, {despite: [shared]})};
}

test('C4: when both share the key and a note, what stays out because the person withdrew that note is not asked about later', t => {
  const w = workspace(t);
  const text = 'El invernadero inventado tiene goteras';
  const {to, from, again} = sharedKey(w, text, text);
  const done = w.joined(to, from, choice => choice.kind === 'withdrawn_in_source' ? 'withdraw' : undefined);
  assert.deepEqual([done.enter, done.left_out.withdrawn_text_or_id], [[], [again]]);
  assert.deepEqual(to.current(), []);
  assert.deepEqual(w.settled(to, from).left_out.withdrawn_text_or_id, [again]);
});

// Each of the two withdraws the note they share, and the source saves its text again.
test('C3: what both withdrew on their own stays out also when they share the key and the identifier, and nothing is asked', t => {
  const text = 'El invernadero inventado tiene goteras';
  for (const [how, again] of [['whole', text], ['whole', 'el INVERNADERO inventado tiene goteras'], ['without a mark', text], ['put back', text]]) {
    const w = workspace(t);
    const {to, from, shared, again: saved} = sharedKey(w, text, again);
    const copy = join(w.dir, 'before-revoke.sqlite');
    copyFileSync(to.database, copy);
    to.revoke(shared);
    // The line of an older Cortex, which made no marks; and a database from before the withdrawal, which only the ledger knows.
    if (how === 'without a mark') {
      for (const file of [to.database + '.withdrawn', ...readdirSync(join(to.state, 'withdrawn')).map(name => join(to.state, 'withdrawn', name))]) {
        writeFileSync(file, readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.stringify({...JSON.parse(line), mark: undefined}) + '\n').join(''));
      }
    }
    if (how === 'put back') copyFileSync(copy, to.database);
    const enters = from.save('El invernadero inventado es de cristal');
    const seen = w.summary(to, from);
    assert.deepEqual([seen.choices, seen.enter, seen.left_out.withdrawn_text_or_id], [[], [enters], [saved]], how);
    cutBeforeCommit(w, to, from, {}, seen.fingerprint);
    assert.equal(w.summary(to, from).fingerprint, seen.fingerprint, how);
    w.ok(w.apply(to, from, seen.fingerprint));
    assert.deepEqual(to.current().map(note => note.id), [enters], how);
    assert.deepEqual(w.settled(to, from).left_out.withdrawn_text_or_id, [saved], how);
  }
});

test('C3: what the destination knows as withdrawn only from an earlier join is still asked, and the question says that it knows it', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'El granero inventado tiene ratones';
  const gone = from.save(text);
  from.revoke(gone);
  w.joined(to, from);
  const again = from.save(text, {despite: [gone]});
  const [choice, ...others] = w.summary(to, from).choices;
  assert.deepEqual([choice.kind, choice.source_id, choice.known_in_destination, others], ['withdrawn_and_saved_again', again, true, []]);
  const plain = w.run(w.argv('summary', to, from).filter(arg => arg !== '--json'));
  assert.match(plain.stdout, /el destino también lo recuerda como retirado/);
  w.joined(to, from, () => 'enter');
  assert.deepEqual(to.current().map(note => note.id), [again]);
  w.settled(to, from);
});

test('C4: an answer that lets a text enter does nothing when another withdraws it, the summary names it, and it does not enter later', t => {
  const w = workspace(t);
  const {to, from, again} = sharedKey(w, 'El invernadero inventado tiene goteras', 'el INVERNADERO inventado tiene goteras');
  const {choices} = w.summary(to, from);
  assert.deepEqual(choices.map((choice: Json) => choice.kind).sort(), ['withdrawn_and_saved_again', 'withdrawn_in_source']);
  const answers = Object.fromEntries(choices.map((choice: Json) => [choice.choice, choice.kind === 'withdrawn_in_source' ? 'withdraw' : 'enter']));
  const unneeded = choices.find((choice: Json) => choice.kind === 'withdrawn_and_saved_again').choice;
  const seen = w.summary(to, from, answers);
  assert.deepEqual([seen.answers_not_needed, seen.enter, seen.left_out.withdrawn_text_or_id], [[unneeded], [], [again]]);
  w.ok(w.apply(to, from, seen.fingerprint, answers));
  assert.deepEqual(to.current(), []);
  w.settled(to, from);
});

test('C4: after a cut, the same command also finishes with an answer that another one left without effect', t => {
  const w = workspace(t);
  const [to, from] = [w.base('main'), w.base('two')];
  const text = 'El astillero inventado está vacío';
  to.save(text);
  const gone = from.save(text);
  from.revoke(gone);
  from.save('el ASTILLERO inventado está vacío', {despite: [gone]});
  const answers = Object.fromEntries(w.summary(to, from).choices.map((choice: Json) =>
    [choice.choice, choice.kind === 'withdrawn_in_source' ? 'withdraw' : 'enter']));
  const seen = w.summary(to, from, answers);
  assert.deepEqual([Object.keys(answers).length, seen.answers_not_needed.length], [2, 1]);
  cutBeforeCommit(w, to, from, answers, seen.fingerprint);
  assert.equal(to.holds(text), true);
  w.ok(w.apply(to, from, seen.fingerprint, answers));
  assert.deepEqual([to.holds(text), to.current()], [false, []]);
  w.settled(to, from);
});

test('C4: a replacement that could not be done in a join is not done alone by a later one', t => {
  const w = workspace(t);
  const from = w.base('two');
  const shared = ['El muelle inventado tiene grúa', 'El muelle inventado tiene faro'].map(text => from.save(text));
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  const [first, second] = ['El muelle inventado tiene dos grúas', 'El muelle inventado tiene dos faros'];
  // What replaces the second derives from the first, and what replaces the first says what a note derived from the second said.
  const below = [to.save(second), to.save(first)];
  below.forEach((id, index) => to.use(store => store.execute(to.scope, 'claim_add', {statement: `Conclusión inventada ${index}`,
    idempotency_key: `claim-${index}`, support: [{record_id: shared[index], group: 'g'}, {record_id: id, derived_from: shared[index]}]})));
  to.correct(below[1], 'El muelle inventado tiene tres grúas');
  from.correct(shared[0], first);
  from.correct(shared[1], second);
  const done = w.joined(to, from, choice => choice.kind === 'replaced_in_source' ? 'replace' : undefined);
  assert.deepEqual(done.not_replaced.sort(), [...shared].sort());
  const now = to.current();
  for (const id of shared) assert.ok(now.some(note => note.id === id));
  w.settled(to, from);
});

// Three programs, one of which writes its labels inside the text.
const GONE = ['La ruta inventada vieja pasa por el río', 'El taller inventado cierra en agosto'];
function threePrograms(w: ReturnType<typeof workspace>) {
  const [a, b, c] = [w.base('main'), w.base('two'), w.base('three')];
  a.save('El taller inventado abre a las siete', {kind: 'fact', project: 'alfa', door: 'terminal'});
  a.save('La regla inventada: probar antes de subir', {kind: 'rule', door: 'form'});
  a.revoke(a.save(GONE[0]));
  b.save('[decision] El taller inventado abre a las siete #alfa');
  b.save('[rule] Los planos inventados van en azul project=alfa');
  b.revoke(b.save(GONE[1]));
  c.save('La regla inventada: probar antes de subir', {kind: 'rule', door: 'terminal', observed_at: '2026-02-03T00:00:00Z'});
  c.save(GONE[0], {door: 'form'});
  c.save(GONE[1], {door: 'form'});
  c.correct(c.save('El faro inventado tiene un guarda', {door: 'form', project: 'beta'}), 'El faro inventado tiene dos guardas', 'form');
  c.save('El muelle inventado mide cien metros', {kind: 'fact', door: 'form'});
  return [a, b, c];
}

// The list taken before: every identifier with the fingerprint of its text, and with that of the whole note.
const inventory = (bases: Base[]) => bases.map(side => side.current().map(note => ({id: note.id, text: sha(note.text), whole: sha(note), door: note.entered_via})));

// What is wrong with the destination, compared with that list.
function faults(to: Base, list: ReturnType<typeof inventory>, gone: string[]): string[] {
  const now = inventory([to])[0];
  const withdrawn = new Set(gone.map(text => sha(text)));
  const found: string[] = [];
  const first = new Map<string, ReturnType<typeof inventory>[0][0]>();
  for (const note of list.flat()) {
    if (withdrawn.has(note.text)) continue;
    const times = now.filter(other => other.text === note.text).length;
    if (times === 0) found.push('lost');
    if (times > 1) found.push('duplicated');
    if (!first.has(note.text)) first.set(note.text, note);
  }
  if (gone.some(text => to.holds(text))) found.push('revived');
  for (const note of first.values()) {
    const held = now.find(other => other.id === note.id);
    if (held && held.door !== note.door) found.push('door');
    else if (held && held.whole !== note.whole) found.push('changed');
  }
  return [...new Set(found)].sort();
}

test('C5: three programs end in one database, each note once, and the tagged phrase stays apart and is counted as similar', t => {
  const w = workspace(t);
  const [a, b, c] = threePrograms(w);
  const list = inventory([a, b, c]);
  const tagged = b.current().find(note => note.text.startsWith('[decision]'))!;
  const second = w.joined(a, b);
  const plain = a.current().find(note => note.text === 'El taller inventado abre a las siete')!;
  assert.deepEqual(second.similar, [{record_id: tagged.id, like: [plain.id], like_withdrawn: false}]);
  const third = w.joined(a, c);
  assert.deepEqual([second.enter.length, third.enter.length, third.already.length, third.left_out.withdrawn_text_or_id.length], [2, 2, 1, 2]);
  assert.deepEqual(faults(a, list, GONE), []);
  // Six different phrases that nobody withdrew.
  assert.equal(a.current().length, 6);
  for (const text of GONE) stopped(a, text);
  for (const side of [b, c]) w.settled(a, side);
});

const IMPOSTORS: Array<[fault: string, file: string, from: string, to: string]> = [
  ['lost', 'store.ts', 'for (const note of work.enter) this.insert(', 'for (const note of work.enter.filter(({text}) => !text!.includes("muelle"))) this.insert('],
  ['duplicated', 'bundle.ts', '?? same.find(other => other.kind === note.kind && other.project === note.project) ?? same[0];', ';'],
  ['revived', 'bundle.ts', 'if (withdrawnThere(note.text!)) {', 'if (false) {'],
  ['door', 'store.ts', "this.insert(namespace, {...note, version: 1, withdrawn_at: null});\n      for (const {note, id, there}",
    "this.insert(namespace, {...note, version: 1, withdrawn_at: null, entered_via: 'direct'});\n      for (const {note, id, there}"],
];
for (const [fault, file, good, bad] of IMPOSTORS) {
  test(`C5: the comparison fails an impostor (${fault})`, t => {
    const w = workspace(t);
    const [a, , c] = threePrograms(w);
    const list = inventory([a, c]);
    const copy = join(w.dir, 'impostor');
    for (const name of ['src', 'scripts']) cpSync(join(ROOT, name), join(copy, name), {recursive: true});
    writeFileSync(join(copy, 'package.json'), '{"type":"module"}');
    const path = join(copy, 'src', file);
    const source = readFileSync(path, 'utf8');
    assert.equal(source.split(good).length, 2, `${file} no longer holds the line the impostor changes`);
    writeFileSync(path, source.replace(good, () => bad));
    const script = join(copy, 'scripts/join_stores.ts');
    const {fingerprint} = w.ok(w.run(w.argv('summary', a, c), script));
    w.ok(w.run(w.argv('apply', a, c, {}, ['--confirm', fingerprint, '--backup', w.backups]), script));
    const found = faults(a, list, [GONE[0]]);
    assert.ok(found.includes(fault), JSON.stringify(found));
  });
}

test('the summary does not tell a terminal what to do, and shows texts only when asked', t => {
  const w = workspace(t);
  const from = w.base('two');
  const id = from.save('El buzón inventado');
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  rewrite(from, id, 'El buzón inventado \u001b[2J \u202e nuevo');
  const args = w.argv('summary', to, from).filter(arg => arg !== '--json');
  assert.doesNotMatch(w.run(args).stdout, /buzón/);
  const {stdout} = w.run([...args, '--with-text']);
  assert.match(stdout, /buzón/);
  assert.doesNotMatch(stdout, /[\u001b\u202e]/);
});

test('the same file twice is refused, and the guide names the real script', t => {
  const w = workspace(t);
  const to = w.base('main');
  w.fails(w.run(w.argv('summary', to, to)), 'INVALID_INPUT', /JOIN_SAME_DATABASE/);
  const guide = readFileSync(join(ROOT, 'docs/guides/join-stores.md'), 'utf8');
  for (const word of ['scripts/join_stores.ts summary', 'scripts/join_stores.ts apply', '--confirm', '--backup', 'before-join-', 'withdrawal.key',
    'hidden already', 'the one exception']) {
    assert.ok(guide.includes(word), word);
  }
});

// ── What another line of work added ────────────────────────────────────────

// One of each thing that a join does not take, and what the summary calls it.
const NOT_YET: Array<[string, (b: Base) => void]> = [
  ['validity', b => void b.use(store => store.execute(b.scope, 'observe', {source_ref: 'invented:scoped', observed_at: '2026-12-20T09:00:00Z',
    text: 'una nota inventada con ámbito', idempotency_key: 'scoped', scope: {origin: 'A'}}))],
  ['set_aside', b => setAside(b, b.save('un aviso inventado que ya no se usa'))],
  ['unions', b => void unite(b)],
  ['criteria', b => b.use(store => store.addCriterion(b.scope, 'criterion-1', ruleFrom({kind: 'repeated', action: 'keep_newest'}), 'terminal', null))],
  ['conditions', b => void withStateDir(b.state, () => depends(b.database, b.scope, 'add',
    {dependent_id: b.save('una nota inventada que depende'), condition_id: b.save('la nota inventada de la que depende')}))],
  ['sources', b => void b.use(store => runSources(store, b.scope, 'register', {domain: 'actas', resource: 'acta-1', state: 'no_access', idempotency_key: 's'}))],
  ['agenda', b => void b.use(store => intend(b, store, 'una tarea inventada'))],
  ['inquiries', b => { const question = b.save('¿por qué gotea el depósito inventado?');
    b.use(store => runResearch(store, b.scope, 'open', {question_record_id: question, idempotency_key: 'o'})); }],
  ['names', b => void b.use(store => store.acceptProposal(b.scope, 'thing-1', {operation: 'entity', action: 'create', name: 'el molino inventado', class: 'sitio'},
    () => {}))],
  ['reviews', b => { const id = b.save('un precio inventado con fecha');
    const db = new DatabaseSync(b.database);
    try { record(db, b.scope.namespace, id, {valid_until: '2041-06-30'}, 'terminal'); } finally { db.close(); } }],
];
// How the guide names each of them.
const IN_THE_GUIDE: Record<string, string> = {set_aside: 'set aside', unions: 'unions', criteria: 'criteria', conditions: 'conditions between notes',
  sources: 'registered sources', agenda: 'intentions of the agenda', inquiries: 'research inquiries', names: 'things with a name',
  reviews: 'notes with a review date', validity: 'notes that say where they hold or what they may be used for'};
test('the guide names each thing that stops a join', () => {
  const said = readFileSync(join(ROOT, 'docs/guides/join-stores.md'), 'utf8').split('\n').find(line => line.startsWith('Some things cannot be joined yet'))!;
  for (const [name] of NOT_YET) assert.ok(said.includes(IN_THE_GUIDE[name]!), name);
});
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const intend = (b: Base, store: Store, text: string) => (runAgenda(store, b.scope, 'add', {source_ref: 'invented:agenda', observed_at: '2026-12-20T09:00:00Z', text,
  type: 'intention', match: 'all', conditions: [{on: 'date', at: inDays(10)}], expires_at: inDays(20), idempotency_key: text}) as Json).agenda_id as string;
const setAside = (b: Base, record_id: string) => void b.use(store => store.setAside(b.scope, 'set_aside', {record_id, expected_version: 1}, true));
function unite(b: Base): string {
  const texts = ['El molino inventado muele los martes. Tiene dos ruedas.', 'El molino inventado lo lleva una vecina. Los lunes descansa.'];
  const left = texts.map(text => b.save(text));
  return b.use(store => store.applyUnion(b.scope, 'card-1', {left, batch_id: 'batch-1', position: 0}, () => {
    const sentences = [{record_id: left[0], sentence: 1, text: 'El molino inventado muele los martes.'}, {record_id: left[1], sentence: 2, text: 'Los lunes descansa.'}];
    return {text: sentences.map(({text}) => text).join('\n'), source_ref: 'invented:a', observed_at: '2026-12-20T09:00:00Z', sentences};
  }, 'terminal').record_id);
}

test('what a join cannot take yet is said, and it stops before it writes or copies anything', t => {
  for (const [name, add] of NOT_YET) {
    const w = workspace(t);
    const [to, from] = [w.base('main'), w.base('two')];
    from.save('una nota inventada del origen');
    add(from);
    const before = [to.bytes(), from.bytes()];
    const said = w.summary(to, from);
    assert.deepEqual([name, said.cannot_join_yet], [name, {source: {[name]: 1}, destination: []}]);
    const told = w.run(w.argv('summary', to, from).filter(flag => flag !== '--json')).stdout;
    assert.match(told, /No se puede juntar todavía[^]*No se ha escrito nada/);
    // The person reads what stops it, in words.
    assert.match(told, /\n  en el origen, (?!undefined)[^:\n]+: 1\n/, name);
    const refused = w.apply(to, from, said.fingerprint);
    assert.deepEqual([refused.status, refused.stdout, JSON.parse(refused.stderr).error], [1, '', 'JOIN_NOT_YET'], name);
    assert.deepEqual([[to.bytes(), from.bytes()], readdirSync(w.backups)], [before, []], name);
    // The store does not either, whoever calls it.
    assert.throws(() => withStateDir(from.state, () => from.use(source => source.joining(from.scope, side => withStateDir(to.state, () => {
      const store = new Store(to.database);
      try { store.join(to.scope, side, {}, said.fingerprint, 'nowhere'); } finally { store.close(); }
    })), true)), {code: 'JOIN_NOT_YET'});
  }
});

test('a note that the destination has and does not use is said, and the join does not pass over it', t => {
  const w = workspace(t);
  const TEXT = 'el pozo inventado se limpia en abril';
  const to = w.base('to'), from = w.base('from');
  const kept = to.save(TEXT);
  from.save(TEXT);
  setAside(to, kept);
  assert.deepEqual(w.summary(to, from).cannot_join_yet, {source: {}, destination: [kept]});
  const other = w.base('other');
  const task = other.use(store => intend(other, store, TEXT));
  assert.deepEqual(w.summary(other, from).cannot_join_yet, {source: {}, destination: [task]});
  // Those it has and that are about something else are no trouble.
  const third = w.base('third');
  for (const [, add] of NOT_YET) add(third);
  const done = w.joined(third, from);
  assert.equal(done.joined, true);
  assert.deepEqual(third.search('pozo inventado').length, 1);
});

const rests = (b: Base, dependent_id: string, condition_id: string) =>
  void withStateDir(b.state, () => depends(b.database, b.scope, 'add', {dependent_id, condition_id}));

test('a note of the destination whose condition is not met is not in use there either: it is said, and the join does not pass over it', t => {
  const w = workspace(t);
  const TEXT = 'el pozo inventado se limpia en abril';
  const [to, from] = [w.base('to'), w.base('from')];
  const [kept, needed] = [to.save(TEXT), to.save('la bomba inventada sigue en el pozo')];
  rests(to, kept, needed);
  from.save(TEXT);
  assert.deepEqual(w.summary(to, from).cannot_join_yet, {source: {}, destination: []});
  to.revoke(needed);
  assert.deepEqual(to.search('pozo'), []);
  const before = [to.bytes(), from.bytes()];
  const said = w.summary(to, from);
  assert.deepEqual([said.already.length, said.cannot_join_yet], [1, {source: {}, destination: [kept]}]);
  assert.match(w.run(w.argv('summary', to, from).filter(flag => flag !== '--json')).stdout, /condición que no se cumple[^]*No se ha escrito nada/);
  w.fails(w.apply(to, from, said.fingerprint), 'JOIN_NOT_YET', /not in use/);
  assert.deepEqual([[to.bytes(), from.bytes()], readdirSync(w.backups)], [before, []]);
});

// Both have a note and what it rests on, and only the destination knows that it does.
function resting(w: ReturnType<typeof workspace>) {
  const from = w.base('two');
  const [note, needed] = [from.save('el pozo inventado se limpia en abril'), from.save('la bomba inventada es nueva')];
  const to = w.base('main', 'two');
  copyFileSync(from.database, to.database);
  rests(to, note, needed);
  return {to, from, note, needed};
}

test('a note that an answer would leave without its condition is said before it is written, and the other answer joins', t => {
  for (const [leave, takes] of [[(from: Base, id: string) => void from.revoke(id), 'withdraw'],
    [(from: Base, id: string) => void from.correct(id, 'la bomba inventada es vieja'), 'replace']] as const) {
    const w = workspace(t);
    const {to, from, note, needed} = resting(w);
    leave(from, needed);
    const [choice] = w.summary(to, from).choices;
    const answers = {[choice.choice]: takes};
    const before = to.bytes();
    const said = w.summary(to, from, answers);
    assert.deepEqual([takes, said.cannot_join_yet], [takes, {source: {}, destination: [note]}]);
    w.fails(w.apply(to, from, said.fingerprint, answers), 'JOIN_NOT_YET', /not in use/);
    assert.deepEqual([to.bytes(), to.search('pozo')], [before, [note]]);
    w.joined(to, from, () => 'keep');
    assert.deepEqual(to.search('pozo'), [note]);
  }
});

test('a note of the destination that is not in use is not replaced by one of the source without saying so', t => {
  // The one that replaces it would be in use though a person set the old one aside, or would wait for the condition that it inherits.
  for (const [name, leave] of [['set aside', (to: Base, id: string) => setAside(to, id)], ['condition', (to: Base, id: string) => {
    const needed = to.save('la cuadrilla inventada sigue contratada');
    rests(to, id, needed);
    to.revoke(needed);
  }]] as const) {
    const w = workspace(t);
    const from = w.base('two');
    const old = from.save('el pozo inventado se limpia en abril');
    const to = w.base('main', 'two');
    copyFileSync(from.database, to.database);
    leave(to, old);
    from.correct(old, 'el pozo inventado se limpia en mayo');
    const [choice] = w.summary(to, from).choices;
    assert.deepEqual([name, choice.kind], [name, 'replaced_in_source']);
    assert.deepEqual([name, w.summary(to, from, {[choice.choice]: 'replace'}).cannot_join_yet], [name, {source: {}, destination: [old]}]);
    assert.deepEqual([name, w.summary(to, from, {[choice.choice]: 'keep'}).cannot_join_yet], [name, {source: {}, destination: []}]);
  }
});

test('a note that the join replaces together with its condition is said, because the new one would wait for the old condition', t => {
  const w = workspace(t);
  const {to, from, note, needed} = resting(w);
  from.correct(note, 'el pozo inventado se limpia en mayo');
  from.correct(needed, 'la bomba inventada es vieja');
  const answers = Object.fromEntries(w.summary(to, from).choices.map((choice: Json) => [choice.choice, 'replace']));
  assert.equal(Object.keys(answers).length, 2);
  assert.deepEqual(w.summary(to, from, answers).cannot_join_yet, {source: {}, destination: [note]});
});

test('every table of the database is known to the join, by the copy it makes first too', () => {
  const declared = [...TABLES.join('\n').matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(found => found[1]);
  const taken = ['cortex_meta', 'records', 'receipts', 'proposal_outcomes', 'supersessions', 'superseded_texts', 'departures', 'withdrawal_overrides', 'claims', 'claim_refs',
    'statement_sources', 'withdrawals', 'withdrawal_sources', 'control_questions'];
  const parts = ['agenda_outcomes', 'agenda_deferrals', 'source_revisions', 'source_notes', 'source_reasons', 'source_seals', 'research_links', 'research_reopenings',
    'entity_names', 'entity_exclusions'];
  assert.deepEqual(declared.filter(name => !taken.includes(name) && !parts.includes(name)).sort(), Object.values((bundle as Json).NOT_JOINED).sort());
  // One that is not in this list has to be put in one of the two: joined, or said by name.
  assert.deepEqual(Object.keys((bundle as Json).NOT_JOINED).sort(), NOT_YET.map(([name]) => name).sort());
});

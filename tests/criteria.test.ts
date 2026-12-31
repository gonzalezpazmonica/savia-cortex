import { HANG_MS } from './support/hang.ts';
// SC-029: criteria. A decision of the person kept as a rule in plain words, which resolves by itself the tidy proposals of its
// class. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { CLASSES, NEVER, type Rule, ruleFrom, textOf } from '../src/criteria.ts';
import { approve, decline, draft, keep, overview, revoke, showPending } from '../src/criteria_tray.ts';
import { Store } from '../src/store.ts';
import { applyBatch, showBatch, undo } from '../src/tidy_apply.ts';
import { type Candidate, type Kind, type Source, TidyStore } from '../src/tidy_store.ts';
import { NODE_FLAGS, OBSERVED, proposalsFixture, root, scope, type Json } from './support/proposals.ts';

const REASON: Record<Kind, Candidate['reason']> = {repeated: 'same_text', similar: 'spacing_or_accents', same_idea: 'same_meaning',
  contradiction: 'conflict', past_date: 'date_passed'};
const card = (kind: Kind, ...ids: string[]): Candidate => ({kind, reason: REASON[kind], notes: ids.map(record_id => ({record_id, version: 1}))});
const OLDEST: Rule = {kind: 'repeated', action: 'keep_oldest'};
const NEWEST: Rule = {kind: 'repeated', action: 'keep_newest'};
const EXPIRED: Rule = {kind: 'past_date', action: 'set_aside'};
const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function setup(t: TestContext) {
  const f = proposalsFixture(t);
  const open = <T>(use: (tidy: TidyStore, main: Store) => T, who = scope): T => {
    const tidy = new TidyStore(f.proposals, {mainPath: f.database});
    try {
      const main = new Store(f.database);
      try { return use(tidy, main); } finally { main.close(); }
    } finally { tidy.close(); }
  };
  let n = 0;
  const note = (text: string, more: Json = {}) => f.main(store => (store.execute(scope, 'observe', {source_ref: 'reunión', observed_at: OBSERVED, text,
    idempotency_key: `n${++n}`, ...more}) as {record_id: string}).record_id);
  const pair = (text = `Dato inventado ${++n}.`, more: Json = {}) => [note(text, more), note(text, more)];
  const propose = (items: Candidate[], source: Source = 'rule') => open((tidy, main) => tidy.propose(main, scope, source, items));
  const waiting = () => open((tidy, main) => tidy.summary(main, scope)).waiting;
  // The person proposes a rule, reads it and says yes to that text.
  const accept = (rule: Json, replaces?: string) => open((tidy, main) => {
    const {draft_id, hash} = draft(tidy, main, scope, rule, 'person', replaces);
    return approve(tidy, main, scope, draft_id, hash);
  });
  const answer = (kind: Kind, to: (shown: Json) => Json) => open((tidy, main) => {
    const shown = showBatch(tidy, main, scope, kind);
    return applyBatch(tidy, main, scope, {schema_version: 1, kind, batch_hash: shown.batch_hash,
      cards: shown.cards.map(one => ({proposal_id: one.proposal_id, card_hash: one.card_hash, ...to(one)}))});
  });
  const back = (id: string) => open((tidy, main) => undo(tidy, main, scope, id, true));
  const see = () => open((tidy, main) => overview(tidy, main, scope));
  const withdraw = (id: string, version = 1) => f.main(store => store.execute(scope, 'revoke',
    {record_id: id, expected_version: version, reason: 'sintético', idempotency_key: `r-${id}`}));
  const status = (...ids: string[]) => f.main(store => (store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'get', record_ids: ids}]}) as Json).steps[0].records.map((row: Json) => row.status));
  const raw = (sql: string, ...bind: string[]) => {
    const db = new DatabaseSync(f.database);
    try { return db.prepare(sql).all(...bind) as Json[]; } finally { db.close(); }
  };
  const cli = (args: string[], env: Json = {}, input = '') => spawnSync(process.execPath, [...NODE_FLAGS, 'src/cli.ts', args[0], args[1], f.scopePath, f.database,
    f.proposals, ...args.slice(2)], {cwd: root, encoding: 'utf8', timeout: HANG_MS, input, env: {...process.env, ...env}});
  return {...f, open, note, pair, proposeCards: propose, waiting, accept, answer, back, see, withdraw, status, raw, run: cli};
}
const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
// Makes a note as old as it says; the database lets nobody do it, so it is done as a file from before would have it.
const age = (f: ReturnType<typeof setup>, id: string, n: number) => f.raw('UPDATE records SET recorded_at=? WHERE id=?', days(n), id);
const codeOf = (run: () => unknown) => { try { run(); } catch (error) { return (error as {code: string}).code; } return undefined; };

// ── C1: it starts from a yes to its exact text ─────────────────────────────

test('C1: a rule proposed by anybody does nothing until the person says yes to its exact text', t => {
  const f = setup(t);
  const [a, b] = f.pair();
  const made = f.open((tidy, main) => draft(tidy, main, scope, OLDEST, 'assistant'));
  assert.equal(made.text, textOf(OLDEST));
  assert.equal(f.proposeCards([card('repeated', a, b)]).added.length, 1);
  assert.equal(f.waiting(), 1);
  const say = (hash: string) => f.open((tidy, main) => approve(tidy, main, scope, made.draft_id, hash));
  assert.throws(() => say('0'.repeat(64)), {code: 'HASH_MISMATCH'});
  assert.deepEqual(f.status(a, b), ['current', 'current']);
  const done = say(made.hash);
  assert.equal(done.criterion_id, made.draft_id);
  // What was already waiting and is of its class is resolved too, and the screen of the yes says how many.
  assert.equal(done.resolved.length, 1);
  assert.deepEqual(f.status(a, b), ['current', 'replaced']);
  // The same yes again changes nothing.
  assert.equal(say(made.hash).already, true);
  assert.equal(f.see().criteria.length, 1);
});

test('C1: a yes cut before the draft is taken out is one criterion, and is not offered again', t => {
  const f = setup(t);
  const made = f.open((tidy, main) => draft(tidy, main, scope, OLDEST, 'person'));
  f.main(store => store.addCriterion(scope, made.draft_id, OLDEST, 'terminal', null));
  assert.deepEqual([f.see().pending.length, f.see().criteria.length], [0, 1]);
  assert.equal(f.open((tidy, main) => approve(tidy, main, scope, made.draft_id, made.hash)).already, true);
});

test('C1: Cortex proposes a criterion after three equal answers of a class, with its cases, and never activates it', t => {
  const f = setup(t);
  const project = {project: 'puente-norte'};
  const kept: string[] = [];
  for (let i = 0; i < 3; i++) {
    assert.equal(f.see().pending.length, 0, `after ${i}`);
    const [a, b] = f.pair(`Medida inventada ${i}.`, project);
    kept.push(a);
    f.proposeCards([card('repeated', a, b)]);
    f.answer('repeated', one => ({answer: 'keep', record_id: one.notes[0].record_id}));
  }
  const {pending, criteria} = f.see();
  assert.equal(criteria.length, 0);
  assert.deepEqual(pending.map(p => [p.by, p.rule]), [['cortex', {...OLDEST, ...project}]]);
  assert.deepEqual(pending[0].cases.map(c => c.notes.map(n => n.text)), [0, 1, 2].map(i => Array(2).fill(`Medida inventada ${i}.`)));
  const [a, b] = f.pair('Otra medida inventada.', project);
  f.proposeCards([card('repeated', a, b)]);
  assert.equal(f.waiting(), 1);
  f.open((tidy, main) => approve(tidy, main, scope, pending[0].draft_id, pending[0].hash));
  assert.equal(f.waiting(), 0);
  assert.equal(f.see().pending.length, 0);
});

test('C1: different answers propose nothing, the number of equal ones is configurable and a no is remembered', t => {
  const f = setup(t);
  const once = (keep: number) => {
    const [a, b] = f.pair();
    f.proposeCards([card('repeated', a, b)]);
    f.answer('repeated', one => ({answer: 'keep', record_id: one.notes[keep].record_id}));
  };
  once(0); once(0); once(1);
  assert.equal(f.see().pending.length, 0);
  const listed = (env: Json) => JSON.parse(f.run(['criterio', 'lista', '--json'], env).stdout).pending;
  assert.equal(listed({}).length, 0);
  assert.equal(listed({CORTEX_CRITERIA_SUGGEST_AFTER: '1'}).length, 0, 'one answer is not a habit');
  once(1);
  const [found] = listed({CORTEX_CRITERIA_SUGGEST_AFTER: '2'});
  assert.equal(found.rule.action, 'keep_newest');
  once(1);
  const [other] = f.see().pending;
  assert.equal(other.draft_id, found.draft_id);
  f.open((tidy, main) => decline(tidy, main, scope, other.draft_id));
  assert.equal(f.see().pending.length, 0);
  assert.equal(JSON.parse(f.run(['criterio', 'lista', '--json'], {CORTEX_CRITERIA_SUGGEST_AFTER: 'x'}).stderr).error, 'INVALID_INPUT');
});

// ── C2: applied alone, registered and undone ───────────────────────────────

test('C2: a proposal of the class of a criterion in force is applied without the tray, is registered and can be undone', t => {
  const f = setup(t);
  const {criterion_id: id} = f.accept(OLDEST);
  const pairs = [f.pair(), f.pair(), f.pair()];
  const said = f.proposeCards(pairs.map(p => card('repeated', ...p)));
  assert.deepEqual([said.added.length, said.resolved?.length, f.waiting()], [0, 3, 0]);
  assert.deepEqual(f.status(...pairs.flat()), pairs.flatMap(() => ['current', 'replaced']));
  const [used] = f.see().criteria;
  assert.equal(used.times, 3);
  assert.deepEqual(used.uses.map(use => use.record_ids), pairs);
  for (const use of used.uses) assert.match(use.at, /^\d{4}-.*Z$/);
  // The receipt in the database says the same, without a text.
  const receipts = f.raw("SELECT response FROM receipts WHERE operation='tidy'").map(row => JSON.parse(row.response));
  assert.deepEqual(receipts.map(r => r.criterion), [id, id, id]);
  assert.ok(!JSON.stringify(receipts).includes('Dato inventado'));
  // One alone, and then all of the criterion.
  assert.deepEqual(f.back(used.uses[1].proposal_id).cards.map(c => c.outcome), ['undone']);
  assert.deepEqual(f.status(...pairs.flat()), ['current', 'replaced', 'current', 'current', 'current', 'replaced']);
  assert.deepEqual(f.back(id).cards.map(c => c.outcome).sort(), ['already_undone', 'undone', 'undone']);
  assert.deepEqual(f.status(...pairs.flat()), Array(6).fill('current'));
  // What the person undid is not applied again.
  assert.equal(f.proposeCards(pairs.map(p => card('repeated', ...p))).answered_before, 3);
});

test('C2: the room of the tray is not for what a criterion covers, and a reader of the database applies nothing', t => {
  const f = setup(t);
  f.proposeCards(Array.from({length: 50}, (_, i) => card('contradiction', f.note(`uno ${i}`), f.note(`otro ${i}`))));
  f.accept(OLDEST);
  assert.equal(f.proposeCards([card('repeated', ...f.pair())]).resolved?.length, 1);
  assert.equal(f.waiting(), 50);
  f.answer('contradiction', () => ({answer: 'later'}));
  const [a, b] = f.pair();
  const tidy = new TidyStore(f.proposals, {mainPath: f.database});
  const reading = new Store(f.database, true);
  try { tidy.propose(reading, scope, 'rule', [card('repeated', a, b)]); } finally { reading.close(); tidy.close(); }
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

test('C2: `cortex ordenar lista` applies first what a criterion covers and was proposed by a reader', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const [a, b] = f.pair();
  const tidy = new TidyStore(f.proposals, {mainPath: f.database});
  const reading = new Store(f.database, true);
  try { assert.equal(tidy.propose(reading, scope, 'rule', [card('repeated', a, b)]).added.length, 1); } finally { reading.close(); tidy.close(); }
  const run = f.run(['ordenar', 'lista']);
  assert.match(run.stdout, /^1 repetida resuelta con tu criterio de \S+ de \d{4}; ninguna espera tu decisión\./);
  assert.deepEqual(f.status(a, b), ['current', 'replaced']);
});

test('C2: cut between the two files, the next command puts the tray right and applies nothing twice', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const [a, b] = f.pair();
  const cut = spawnSync(process.execPath, [...NODE_FLAGS, '--input-type=module', '-e', `
    import { Store } from './src/store.ts'; import { TidyStore } from './src/tidy_store.ts';
    TidyStore.prototype.applied = () => process.kill(process.pid, 'SIGKILL');
    const [db, tray, a, b] = process.argv.slice(1);
    const tidy = new TidyStore(tray, {mainPath: db});
    tidy.propose(new Store(db), ${JSON.stringify(scope)}, 'rule', [{kind: 'repeated', reason: 'same_text', notes: [{record_id: a, version: 1}, {record_id: b, version: 1}]}]);
  `, f.database, f.proposals, a, b], {cwd: root, encoding: 'utf8'});
  assert.equal(cut.signal, 'SIGKILL', cut.stderr);
  assert.equal(f.waiting(), 0);
  assert.deepEqual(f.see().criteria.map(c => c.times), [1]);
  assert.deepEqual(f.back(f.see().criteria[0].uses[0].proposal_id).cards.map(c => c.outcome), ['undone']);
});

// ── C3: what is never left to a criterion ──────────────────────────────────

test('C3: the closed list of what is never delegated', () => {
  assert.deepEqual([...NEVER], ['withdraw', 'send_out', 'accept_new_source', 'create_criterion', 'change_criterion']);
  assert.deepEqual([...new Set(Object.values(CLASSES).flatMap(c => c.actions))].sort(), ['keep_newest', 'keep_oldest', 'set_aside']);
});

for (const action of ['withdraw', 'send_out', 'accept_new_source', 'create_criterion', 'change_criterion']) {
  test(`C3: «${action}» is never delegated: not proposed, not approved, not stored, not restored`, t => {
    const f = setup(t);
    const [a, b] = f.pair();
    const rule = {kind: 'repeated', action} as unknown as Rule;
    assert.throws(() => ruleFrom(rule), {code: 'NOT_DELEGABLE'});
    assert.throws(() => f.accept(rule), {code: 'NOT_DELEGABLE'});
    // A draft written by hand in its file.
    const {draft_id} = f.open((tidy, main) => draft(tidy, main, scope, OLDEST, 'person'));
    const queue = new DatabaseSync(f.proposals);
    queue.prepare('UPDATE criterion_drafts SET rule=? WHERE id=?').run(JSON.stringify(rule), draft_id);
    queue.close();
    assert.ok(codeOf(() => f.open((tidy, main) => approve(tidy, main, scope, draft_id, sha('x')))));
    // The database takes no such rule, whoever writes it.
    f.accept(NEWEST);
    assert.throws(() => f.raw(`INSERT INTO criteria SELECT namespace,'forged',principal,text,?,hash,state,via,approved_at,changed_at,forgiven FROM criteria`,
      JSON.stringify(rule)), /constraint/i);
    const bundle = f.main(store => store.execute(scope, 'export', {})) as Json;
    const {sha256: _, ...body} = bundle;
    body.criteria = [{...body.criteria[0], rule}];
    const target = new Store(join(f.dir, `${action}.sqlite`));
    try { assert.throws(() => target.execute(scope, 'restore', {...body, sha256: sha(body)}), {code: 'INVALID_BUNDLE'}); } finally { target.close(); }
    assert.deepEqual(f.status(a, b), ['current', 'current']);
  });
}

test('C3: a rule cannot be changed once approved, and one that was revoked does not come back', t => {
  const f = setup(t);
  const {criterion_id: id} = f.accept(OLDEST);
  for (const set of ["rule='{\"kind\":\"repeated\",\"action\":\"keep_newest\"}'", "text='otra cosa'", "hash='x'", "principal='x'"]) {
    assert.throws(() => f.raw(`UPDATE criteria SET ${set} WHERE id=?`, id), /criterion/, set);
  }
  f.open((tidy, main) => revoke(tidy, main, scope, id));
  assert.throws(() => f.raw("UPDATE criteria SET state='active' WHERE id=?", id), /criterion/);
});

// ── C4: conditions that a program checks, and any doubt goes to the tray ───

test('C4: only a proposal that meets every condition is of the class', t => {
  const f = setup(t);
  f.accept({...OLDEST, project: 'norte', source_ref: 'acta', older_than_days: 30});
  const make = (more: Json, old: number) => { const p = f.pair(undefined, more); for (const id of p) age(f, id, old); return p; };
  const is = {project: 'norte', source_ref: 'acta'};
  const cases: Array<[string, string[], number]> = [['all of them', make(is, 40), 1], ['another project', make({...is, project: 'sur'}, 40), 0],
    ['no project', make({source_ref: 'acta'}, 40), 0], ['another source', make({...is, source_ref: 'otra'}, 40), 0], ['too new', make(is, 5), 0]];
  // Two notes saved at the very same time: age() gives them the times of two calls, so they are set by hand.
  for (const [label, ids, resolved] of cases) {
    if (resolved) age(f, ids[0], 41);
    assert.equal(f.proposeCards([card('repeated', ...ids)]).resolved?.length ?? 0, resolved, label);
  }
  assert.equal(f.waiting(), 4);
});

test('C4: in doubt it goes to the tray', t => {
  const f = setup(t);
  f.accept(OLDEST);
  f.accept({kind: 'similar', action: 'keep_oldest'});
  f.accept(EXPIRED);
  const waits = (label: string, item: Candidate, source: Source = 'rule') => {
    const before = f.waiting();
    const said = f.proposeCards([item], source);
    assert.deepEqual([said.resolved?.length ?? 0, f.waiting()], [0, before + 1], label);
  };
  waits('a few words are not almost the same', {...card('similar', f.note('Son 40 cajas.'), f.note('Son 55 cajas.')), reason: 'few_words'});
  waits('says spaces and is not so', card('similar', f.note('Son 41 cajas.'), f.note('Son 56 cajas.')));
  waits('of two projects', card('similar', f.note('Son  60 cajas.', {project: 'x'}), f.note('Son 60 cajas.', {project: 'y'})));
  waits('a model says that a date passed', card('past_date', f.note('Hasta mayo firma Luis.')), {model: 'invented:1'});
  waits('the same idea', card('same_idea', f.note('El lunes cierra.'), f.note('No abre los lunes.')));
  waits('they contradict', card('contradiction', f.note('Abre.'), f.note('No abre.')));
  const same = f.pair();
  f.raw('UPDATE records SET recorded_at=? WHERE id IN (?,?)', OBSERVED, ...same);
  waits('saved at the same time: none is the oldest', card('repeated', ...same));
  const [base, copy] = f.pair();
  f.main(store => store.execute(scope, 'claim_add', {statement: 'conclusión', idempotency_key: 'k', support: [{record_id: copy, group: 'g'}]}));
  waits('a conclusion rests on the one that would leave', card('repeated', base, copy));
  assert.equal(f.proposeCards([card('similar', f.note('Son  70 cajas.'), f.note('son 70 cajas.'))]).resolved?.length, 1);
  const date = f.note('Hasta el 1 de mayo de 2020 firma Luis.');
  assert.equal(f.proposeCards([card('past_date', date)]).resolved?.length, 1);
  assert.deepEqual(f.status(date), ['set_aside']);
});

test('C4: two criteria with different answers leave it in the tray and it is said which', t => {
  const f = setup(t);
  const one = f.accept(OLDEST).criterion_id;
  const two = f.accept({...NEWEST, project: 'norte'}).criterion_id;
  const [a, b] = f.pair('Dato que choca.', {project: 'norte'});
  const said = f.proposeCards([card('repeated', a, b)]);
  assert.equal(said.added.length, 1);
  assert.deepEqual(f.status(a, b), ['current', 'current']);
  assert.deepEqual(f.see().clashes, [{proposal_id: said.added[0], criteria: [one, two]}]);
  const run = f.run(['ordenar', 'lista']).stdout;
  assert.ok(run.includes(one) && run.includes(two), run);
  // Two that say the same are not a clash.
  f.open((tidy, main) => revoke(tidy, main, scope, two));
  f.accept({...OLDEST, project: 'norte'});
  assert.equal(f.waiting(), 0);
});

test('C4: a rule out of the closed conditions, or that its text could not say clearly, is refused', () => {
  const wrong: Json[] = [{}, {kind: 'repeated'}, {...OLDEST, action: 'set_aside'}, {...EXPIRED, action: 'keep_oldest'}, {kind: 'contradiction', action: 'keep_newest'},
    {...OLDEST, because: 'x'}, {...OLDEST, project: ''}, {...OLDEST, project: 'a» y de «b'}, {...OLDEST, project: 'a\nb'}, {...OLDEST, source_ref: 'a\u202eb'},
    {...OLDEST, source_ref: null}, {...OLDEST, older_than_days: 0}, {...OLDEST, older_than_days: 1.5}, {...OLDEST, action: 'join'}];
  for (const rule of wrong) assert.throws(() => ruleFrom(rule), {code: 'INVALID_INPUT'}, JSON.stringify(rule));
  const texts = [OLDEST, NEWEST, EXPIRED, {...OLDEST, project: 'n'}, {...OLDEST, project: null}, {...OLDEST, source_ref: 's'}, {...OLDEST, older_than_days: 3},
    {...OLDEST, kind: 'similar'} as Rule].map(textOf);
  assert.equal(new Set(texts).size, texts.length, 'every condition is said');
});

test('C4: two criteria that clash are said also when something rests on, or derives from, the note that one of them would leave', t => {
  const f = setup(t);
  const one = f.accept(OLDEST).criterion_id;
  const two = f.accept({...NEWEST, project: 'norte'}).criterion_id;
  const rests = (id: string, key: string) => f.main(store => store.execute(scope, 'claim_add', {statement: `conclusión ${key}`, idempotency_key: key,
    support: [{record_id: id, group: 'g'}]}));
  const derives = (id: string, key: string) => f.main(store => store.execute(scope, 'claim_add', {statement: `conclusión ${key}`, idempotency_key: key,
    support: [{record_id: id, group: 'g'}, {record_id: f.note(`Resumen inventado: ${key}.`), derived_from: id}]}));
  for (const [label, which, use] of [['a conclusion on the first', 0, rests], ['a conclusion on the last', 1, rests], ['a note from the first', 0, derives],
    ['a note from the last', 1, derives]] as const) {
    const p = f.pair(undefined, {project: 'norte'});
    use(p[which], label);
    const said = f.proposeCards([card('repeated', ...p)]);
    assert.deepEqual([said.added.length, said.resolved], [1, undefined], label);
    assert.deepEqual(f.status(...p), ['current', 'current'], label);
    assert.deepEqual(f.see().clashes.find(clash => clash.proposal_id === said.added[0])?.criteria, [one, two], label);
  }
});

test('C4: without a project, the text says that it is also for the notes that have none', t => {
  const f = setup(t);
  f.accept(OLDEST);
  f.accept(EXPIRED);
  for (const project of [undefined, 'norte']) {
    const said = f.proposeCards([card('repeated', ...f.pair(undefined, {project})), card('past_date', f.note(`Hasta el 1 de mayo de 2020, ${project}.`, {project}))]);
    assert.equal(said.resolved?.length, 2, String(project));
  }
  assert.match(textOf(OLDEST), / tienen el mismo proyecto o ninguno,/);
  assert.match(textOf(EXPIRED), / tiene cualquier proyecto o ninguno,/);
  assert.match(textOf({...OLDEST, older_than_days: 3}), /, tienen el mismo proyecto o ninguno y se guardaron/);
});

test('C4: what the person already answered of the same notes under another kind is not left to a criterion', t => {
  const f = setup(t);
  f.accept(OLDEST);
  f.accept({kind: 'similar', action: 'keep_oldest'});
  const waits = (label: string, p: string[], kind: Kind) => {
    const before = f.waiting();
    const said = f.proposeCards([card(kind, ...p)]);
    assert.deepEqual([said.added.length, said.resolved, f.waiting()], [1, undefined, before + 1], label);
    assert.deepEqual(f.status(...p), ['current', 'current'], label);
    const made = f.open((tidy, main) => draft(tidy, main, scope, {kind, action: 'keep_oldest', source_ref: 'reunión'}, 'person'));
    assert.equal(f.open((tidy, main) => showPending(tidy, main, scope, made.draft_id)).covers, 0, label);
  };
  const undone = f.pair();
  f.back(f.proposeCards([card('repeated', ...undone)]).resolved![0]);
  waits('undone', undone, 'similar');
  const both = f.pair();
  f.proposeCards([card('contradiction', ...both)]);
  f.answer('contradiction', () => ({answer: 'both'}));
  waits('both hold', both, 'repeated');
  // Other notes of the same kind are resolved as before.
  assert.equal(f.proposeCards([card('similar', ...f.pair())]).resolved?.length, 1);
});

// ── C5: seeing and revoking ────────────────────────────────────────────────

test('C5: revoking stops it at once and undoes nothing unless asked', t => {
  const f = setup(t);
  const {criterion_id: id} = f.accept(OLDEST);
  const [a, b] = f.pair();
  f.proposeCards([card('repeated', a, b)]);
  f.open((tidy, main) => revoke(tidy, main, scope, id));
  assert.deepEqual(f.status(a, b), ['current', 'replaced']);
  assert.equal(f.proposeCards([card('repeated', ...f.pair())]).added.length, 1);
  assert.deepEqual(f.see().criteria.map(c => [c.state, c.times]), [['revoked', 1]]);
  assert.deepEqual(f.back(id).cards.map(c => c.outcome), ['undone']);
  assert.equal(f.see().criteria[0].state, 'revoked');
});

test('C5: opening the tray says first what the criteria resolved since the last time', t => {
  const f = setup(t);
  f.accept(OLDEST);
  f.proposeCards([card('repeated', ...f.pair()), card('repeated', ...f.pair()), card('contradiction', f.note('Sí.'), f.note('No.')),
    card('contradiction', f.note('Abre.'), f.note('Cierra.'))]);
  const month = new Intl.DateTimeFormat('es', {month: 'long'}).format(new Date());
  assert.match(f.run(['ordenar', 'lista']).stdout, new RegExp(`^2 repetidas resueltas con tu criterio de ${month} de \\d{4}; 2 esperan tu decisión\\.`));
  assert.doesNotMatch(f.run(['ordenar', 'lista']).stdout, /resueltas con tu criterio/);
  f.proposeCards([card('repeated', ...f.pair())]);
  const json = JSON.parse(f.run(['ordenar', 'lista', '--json']).stdout);
  assert.deepEqual(json.criteria.resolved.map((r: Json) => [r.kind, r.count]), [['repeated', 1]]);
});

test('C5: criteria are of one person: another principal neither sees nor uses them', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const other = {...scope, principal: 'somebody-else'};
  const [a, b] = f.pair();
  f.open((tidy, main) => {
    assert.equal(overview(tidy, main, other).criteria.length, 0);
    assert.equal(tidy.propose(main, other, 'rule', [card('repeated', a, b)]).added.length, 1);
  });
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

test('C5: the command: proposing, seeing, approving, seeing what it did and revoking', t => {
  const f = setup(t);
  const made = JSON.parse(f.run(['criterio', 'proponer', '--tipo', 'repeated', '--accion', 'keep_oldest', '--proyecto', 'norte', '--json']).stdout);
  const shown = f.run(['criterio', 'ver', made.draft_id]);
  // The screen cuts a text into rows behind a margin; put together they are the text, letter by letter.
  const whole = shown.stdout.split('\n').filter(row => row.startsWith('  | ')).map(row => row.slice(4)).join('');
  assert.equal(whole, made.text, shown.stderr);
  assert.ok(shown.stdout.includes(made.hash));
  const wrong = f.run(['criterio', 'aprobar', made.draft_id, '--hash', '0'.repeat(64)]);
  assert.deepEqual([wrong.status, JSON.parse(wrong.stderr).error], [1, 'HASH_MISMATCH']);
  assert.equal(f.run(['criterio', 'aprobar', made.draft_id, '--hash', made.hash]).status, 0);
  const [a, b] = f.pair('Texto visto.', {project: 'norte'});
  f.proposeCards([card('repeated', a, b)]);
  const seen = f.run(['criterio', 'ver', made.draft_id]).stdout;
  assert.ok(seen.includes(a) && seen.includes(b) && seen.includes('Texto visto.'), seen);
  assert.match(f.run(['criterio', 'lista']).stdout, /ha actuado 1 vez/);
  assert.equal(f.run(['criterio', 'revocar', made.draft_id]).status, 0);
  assert.match(f.run(['criterio', 'lista']).stdout, /revocado/);
  assert.equal(f.run(['criterio', 'proponer', '--tipo', 'repeated']).status, 2);
  assert.equal(JSON.parse(f.run(['criterio', 'proponer', '--tipo', 'repeated', '--accion', 'withdraw']).stderr).error, 'NOT_DELEGABLE');
});

// ── C6: used against ───────────────────────────────────────────────────────

test('C6: after two applications undone it stops and asks; keeping it, changing it or taking it away is a yes of the person', t => {
  const f = setup(t);
  const {criterion_id: id} = f.accept(OLDEST);
  const done = f.proposeCards([1, 2, 3, 4, 5].map(() => card('repeated', ...f.pair()))).resolved!;
  f.back(done[0]);
  assert.equal(f.see().criteria[0].state, 'active');
  f.back(done[1]);
  assert.equal(f.see().criteria[0].state, 'paused');
  assert.equal(f.proposeCards([card('repeated', ...f.pair())]).added.length, 1);
  const asks = f.run(['ordenar', 'lista']).stdout;
  assert.match(asks, /mantener/); assert.match(asks, /cambiar/); assert.match(asks, /revocar/);
  // Kept: it counts from there, and takes what waited.
  f.open((tidy, main) => keep(tidy, main, scope, id));
  assert.deepEqual([f.see().criteria[0].state, f.waiting()], ['active', 0]);
  f.back(done[2]);
  assert.equal(f.see().criteria[0].state, 'active');
  f.back(done[3]);
  assert.equal(f.see().criteria[0].state, 'paused');
  // Changed: the new one is approved by its text, and takes the place of the other in one step.
  const next = f.accept(NEWEST, id).criterion_id;
  assert.deepEqual(f.see().criteria.map(c => [c.criterion_id, c.state]), [[id, 'revoked'], [next, 'active']]);
});

test('C6: how many is configurable', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const done = f.proposeCards([card('repeated', ...f.pair())]).resolved!;
  assert.equal(f.run(['ordenar', 'deshacer', done[0], '--yes'], {CORTEX_CRITERIA_STOP_AFTER: '1'}).status, 0);
  assert.equal(f.see().criteria[0].state, 'paused');
});

// ── C7: what was withdrawn does not come back this way ─────────────────────

test('C7: a criterion does not touch a note whose text was withdrawn in another one', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const [a, b] = f.pair('Clave zurcidora-esmeralda.');
  const third = f.note('Clave zurcidora-esmeralda.');
  f.withdraw(third);
  const said = f.proposeCards([card('repeated', a, b)]);
  assert.equal(said.added.length, 1);
  assert.deepEqual(f.status(a, b), ['current', 'current']);
});

test('C7: undoing what a criterion did brings back nothing that was withdrawn since', t => {
  const f = setup(t);
  const {criterion_id: id} = f.accept(OLDEST);
  const [a, b] = f.pair();
  f.proposeCards([card('repeated', a, b)]);
  f.withdraw(b, 2);
  assert.deepEqual(f.back(id).cards.map(c => c.code), ['WITHDRAWN']);
  assert.deepEqual(f.status(b), ['withdrawn']);
});

test('C7: the cases of a proposed criterion have no withdrawn text, in the database or in a screen', t => {
  const f = setup(t);
  const all: string[][] = [];
  for (let i = 0; i < 4; i++) {
    const p = f.pair(`Caso esmeralda-${i}.`);
    all.push(p);
    f.proposeCards([card('repeated', ...p)]);
    f.answer('repeated', one => ({answer: 'keep', record_id: one.notes[0].record_id}));
  }
  f.withdraw(all[3][0]);
  const [found] = f.see().pending;
  const texts = JSON.stringify(found) + f.run(['criterio', 'ver', found.draft_id]).stdout;
  assert.ok(texts.includes('esmeralda-1') && !texts.includes('esmeralda-3'));
  // The same text withdrawn in a note that is not of the case.
  f.withdraw(f.note('Caso esmeralda-2.'));
  assert.deepEqual(f.see().pending, [], 'two cases are left, and they are not enough');
});

test('C7: a criterion whose project or source is a withdrawn text is not approved, applied, shown nor copied', t => {
  const f = setup(t);
  const gone = 'zurcidora esmeralda';
  const {criterion_id: id} = f.accept({...OLDEST, project: gone});
  const {draft_id, hash} = f.open((tidy, main) => draft(tidy, main, scope, {...NEWEST, source_ref: gone}, 'assistant'));
  f.withdraw(f.note(gone));
  assert.throws(() => f.open((tidy, main) => approve(tidy, main, scope, draft_id, hash)), {code: 'WITHDRAWN_BEFORE'});
  assert.equal(f.proposeCards([card('repeated', ...f.pair('Un dato.', {project: gone}))]).added.length, 1);
  const seen = f.see().criteria.find(c => c.criterion_id === id)!;
  assert.deepEqual([seen.text, seen.rule], [null, null]);
  const bundle = f.main(store => store.execute(scope, 'export', {})) as Json;
  assert.equal(bundle.criteria, undefined);
});

test('C7: a rule that waits for a yes and names a withdrawn text is not shown, but it can be refused', t => {
  const f = setup(t);
  const gone = 'zurcidora esmeralda';
  const made = f.open((tidy, main) => [{...OLDEST, project: gone}, {...NEWEST, source_ref: gone}].map(rule => draft(tidy, main, scope, rule, 'assistant').draft_id));
  const fine = f.open((tidy, main) => draft(tidy, main, scope, EXPIRED, 'person')).draft_id;
  f.proposeCards([card('repeated', ...f.pair('Un dato.', {project: gone}))]);
  const screens = () => [JSON.stringify(f.see()), ...[['criterio', 'lista'], ['criterio', 'lista', '--json'], ...made.flatMap(id => [['criterio', 'ver', id],
    ['criterio', 'ver', id, '--json']]), ['ordenar', 'lista'], ['ordenar', 'lista', '--json']].map(args => {
    const run = f.run(args);
    assert.equal(run.status, 0, `${args}: ${run.stderr}`);
    return run.stdout;
  })].join('\n').replaceAll('\n  | ', '');
  assert.ok(screens().includes(gone));
  f.withdraw(f.note(gone));
  assert.ok(!screens().includes(gone));
  const {pending} = f.see();
  assert.deepEqual(pending.map(p => [p.draft_id, p.text, p.rule, p.hash === null]),
    [...made.map(id => [id, null, null, true]), [fine, textOf(EXPIRED), EXPIRED, false]]);
  assert.equal(f.open((tidy, main) => showPending(tidy, main, scope, made[0])).covers, 0);
  assert.match(f.run(['criterio', 'ver', made[0]]).stdout, /nombra algo que se retiró/);
  // Only what can be approved is announced as waiting for a yes.
  assert.match(f.run(['ordenar', 'lista']).stdout, /1 criterio propuesto espera tu sí/);
  // Written down after the withdrawal, neither.
  const run = f.run(['criterio', 'proponer', '--tipo', 'repeated', '--accion', 'keep_oldest', '--origen', gone, '--json']);
  assert.ok(run.status === 0 && !run.stdout.includes(gone), run.stdout);
  for (const id of made) assert.equal(f.run(['criterio', 'rechazar', id]).status, 0);
  assert.equal(f.see().pending.length, 2);
});

test('C7: the cases of a proposed criterion have no note whose project is a withdrawn text', t => {
  const f = setup(t);
  const gone = 'zurcidora esmeralda';
  for (const project of ['norte', gone, 'sur', 'este']) {
    f.proposeCards([card('repeated', ...f.pair(undefined, {project}))]);
    f.answer('repeated', one => ({answer: 'keep', record_id: one.notes[0].record_id}));
  }
  assert.ok(JSON.stringify(f.see().pending).includes(gone));
  f.withdraw(f.note(gone));
  const {pending} = f.see();
  assert.deepEqual(pending.map(p => p.cases.length), [3]);
  assert.ok(!JSON.stringify(pending).includes(gone));
});

// ── C8: they are data of the person ────────────────────────────────────────

test('C8: the backup has the criteria and the restored database applies them; without any the copy is as before', t => {
  const f = setup(t);
  f.note('Una nota.');
  assert.equal((f.main(store => store.execute(scope, 'export', {})) as Json).schema_version, 4);
  const {criterion_id: id} = f.accept({...OLDEST, project: 'norte'});
  const gone = f.accept(EXPIRED).criterion_id;
  f.open((tidy, main) => revoke(tidy, main, scope, gone));
  const bundle = f.main(store => store.execute(scope, 'export', {})) as Json;
  assert.equal(bundle.schema_version, 7);
  assert.equal(f.main(store => store.backupStatus(scope)).bytes, Buffer.byteLength(JSON.stringify(bundle), 'utf8'));
  const g = proposalsFixture(t);
  const target = join(g.dir, 'restored.sqlite');
  copyFileSync(f.database + '.withdrawn', target + '.withdrawn');
  const store = new Store(target, false, undefined, undefined, {exclusive: true});
  try {
    process.env.CORTEX_WITHDRAWAL_WATERMARK = bundle.watermark;
    store.execute(scope, 'restore', bundle);
  } finally { delete process.env.CORTEX_WITHDRAWAL_WATERMARK; store.close(); }
  const tidy = new TidyStore(join(g.dir, 'other.sqlite'), {mainPath: target});
  const main = new Store(target);
  t.after(() => { main.close(); tidy.close(); });
  const view = overview(tidy, main, scope);
  assert.deepEqual(view.criteria.map(c => [c.criterion_id, c.state, c.text]), [[id, 'active', textOf({...OLDEST, project: 'norte'})], [gone, 'revoked', textOf(EXPIRED)]]);
  const add = (key: string) => (main.execute(scope, 'observe', {source_ref: 's', observed_at: OBSERVED, text: 'igual', project: 'norte', idempotency_key: key}) as Json).record_id;
  const [a] = [add('x')];
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  assert.equal(tidy.propose(main, scope, 'rule', [card('repeated', a, add('y'))]).resolved?.length, 1);
});

test('C8: a copy whose criteria were edited restores nothing', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const {sha256: _, ...body} = f.main(store => store.execute(scope, 'export', {})) as Json;
  const [entry] = body.criteria;
  const wrong: Json[] = [{criteria: []}, {criteria: undefined}, {schema_version: 4}, {schema_version: 5}, {criteria: [entry, entry]}, {criteria: [{...entry, rule: NEWEST}]},
    {criteria: [{...entry, text: 'otra cosa'}]}, {criteria: [{...entry, state: 'x'}]}, {criteria: [{...entry, more: 1}]}];
  wrong.forEach((change, i) => {
    const target = new Store(join(f.dir, `bad${i}.sqlite`));
    const edited = {...body, ...change};
    try { assert.throws(() => target.execute(scope, 'restore', {...edited, sha256: sha(edited)}), {code: 'INVALID_BUNDLE'}, JSON.stringify(change)); } finally { target.close(); }
  });
});

test('C8: a new installation has no criterion, and a database made before gets the table', t => {
  const f = setup(t);
  assert.deepEqual([f.see().criteria, f.see().pending], [[], []]);
  const db = new DatabaseSync(f.database);
  db.exec('DROP TABLE criteria; PRAGMA user_version = 6');
  db.close();
  const reading = new Store(f.database, true);
  try { assert.deepEqual(reading.criteria(scope), []); } finally { reading.close(); }
  f.accept(OLDEST);
  assert.equal(f.see().criteria.length, 1);
});

test('the errors, the warnings and the register carry no text of a note', t => {
  const f = setup(t);
  f.accept(OLDEST);
  const marker = 'zurcidora-7731';
  f.proposeCards([card('repeated', ...f.pair(marker))]);
  assert.ok(!readFileSync(f.proposals).includes(marker));
  const run = f.run(['criterio', 'aprobar', marker, '--hash', '0'.repeat(64)]);
  assert.deepEqual(JSON.parse(run.stderr), {error: 'NOT_FOUND'});
  assert.equal(f.open((tidy, main) => codeOf(() => showPending(tidy, main, scope, marker))), 'NOT_FOUND');
});

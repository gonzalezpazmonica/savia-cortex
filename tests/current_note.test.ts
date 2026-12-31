// One rule says which note is in force (`currentNotes` in src/reads.ts) and every read follows it, whatever took the note out
// and also when two things did. Invented data only.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { runAgenda } from '../src/agenda.ts';
import { depends } from '../src/dependencies_cli.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { readRequest } from '../src/start.ts';
import { CortexError, observeFields, type Store } from '../src/store.ts';
import { ruleFrom } from '../src/criteria.ts';
import { resolution } from '../src/criteria_tray.ts';
import { applyBatch, batchHash, showBatch } from '../src/tidy_apply.ts';
import { searchNotes } from '../src/tidy_rules.ts';
import { type Candidate, TidyStore } from '../src/tidy_store.ts';
import { observation, revocation, saved, scope, type Workspace, workspace } from './support/sc014.ts';
import { setAside } from './support/tidied.ts';

type Json = Record<string, any>;
// What takes a note out of what is in force, the one that is said first when there are two.
const OUT = ['withdrawn', 'replaced', 'set_aside', 'condition_not_met', 'agenda'] as const;
type Out = typeof OUT[number];
const TEXT = 'el faro inventado se pinta de verde en mayo', WORD = 'faro';
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

type Scene = ReturnType<typeof scene>;
function scene(t: TestContext, agenda: boolean) {
  const w = workspace(t), store = w.open();
  const labels = {project: 'costa', kind: 'dato'};
  const base = saved(store, 'base', 'la escalera inventada sigue entera');
  const note = agenda ? (runAgenda(store, scope, 'add', {...observation('note', TEXT), ...labels, type: 'intention', match: 'all',
    conditions: [{on: 'date', at: inDays(100)}], expires_at: inDays(200)}) as Json).agenda_id as string : saved(store, 'note', TEXT, labels);
  const twin = saved(store, 'twin', TEXT.toUpperCase(), labels);
  // An intention is no evidence, so its claim rests on its twin.
  const claim = (store.execute(scope, 'claim_add', {statement: 'conviene comprar pintura', idempotency_key: 'claim',
    support: [{record_id: agenda ? twin : note, group: 'g'}]}) as Json).claim_id as string;
  depends(w.db, scope, 'add', {dependent_id: note, condition_id: base});
  new ProposalStore(w.proposals, {mainPath: w.db}).close();
  const tray = new TidyStore(w.proposals, {mainPath: w.db});
  t.after(() => tray.close());
  return {w, store, base, note, twin, claim, tray};
}

const LEAVE: Record<Exclude<Out, 'agenda'>, (s: Scene) => unknown> = {
  withdrawn: ({store, note}) => store.execute(scope, 'revoke', {...revocation('out', note), expected_version: store.note(scope, note).version}),
  replaced: ({store, note}) => store.inBatch(scope, steps => {
    steps.observe({...observeFields({...observation('new', 'la torre inventada se pinta de azul en junio')}),
      replacing: {targets: [{record_id: note, expected_version: 1}], reason_code: 'outdated'}});
    steps.settle();
  }),
  set_aside: ({store, note}) => setAside(store, note),
  condition_not_met: ({store, base}) => store.execute(scope, 'revoke', revocation('base-out', base)),
};

const pair = (s: Scene): Candidate => ({kind: 'same_idea', reason: 'same_meaning', notes: [s.note, s.twin].map(record_id => ({record_id, version: 1}))});

// In which reads the note comes out as one in force.
const ALL = ['search', 'find', 'batch search', 'batch find', 'list', 'start', 'context', 'sent out', 'tidy'];
function served({store, note, tray, ...s}: Scene): string[] {
  const holds = (reply: unknown) => [note, TEXT].some(sign => JSON.stringify(reply).includes(sign));
  const query = {query: WORD, limit: 50};
  const [search, find, list] = store.reader(scope).batch({schema_version: 1,
    steps: [{op: 'search', ...query}, {op: 'find', ...query}, {op: 'list', limit: 100, text: true}]}).steps;
  const {notes, objections, claims} = (store.reader(scope) as Json).context({intent: 'pintar el faro de verde en mayo', layer: 'summary'}) as Json;
  const start = readRequest(store, scope, {schema_version: 1, steps: [{op: 'start', project: 'costa', kinds: ['dato'], max_bytes: 100_000}]}) as Json;
  // What a model says of the two, and what the rules find.
  tray.propose(store, scope, {model: 'invented:1'}, [pair({store, note, tray, ...s})]);
  searchNotes(tray, store, scope);
  const cards = (['same_idea', 'similar'] as const).map(kind => showBatch(tray, store, scope, kind).cards);
  const replies: Json = {search: store.execute(scope, 'search', query), find: store.execute(scope, 'find', query), 'batch search': search, 'batch find': find,
    list, start: start.steps[0].notes, context: [notes, objections, claims], 'sent out': store.outgoing(scope.namespace, ['costa'], out => out), tidy: cards};
  return ALL.filter(name => holds(replies[name]));
}
const step = ({store, note}: Scene) => (store.reader(scope).batch({schema_version: 1, steps: [{op: 'get', record_ids: [note]}]}).steps[0] as Json).records[0] as Json;
const explained = ({store, claim}: Scene) => ((store.reader(scope) as Json).explain({claim_id: claim}) as Json).state as string;

test('a note that nothing takes out is in every read, and what rests on it stands', t => {
  const s = scene(t, false);
  assert.deepEqual([step(s).status, step(s).text, explained(s), served(s)], ['current', TEXT, 'current', ALL]);
});

// What the store does not let happen after another thing: only a note that is there and in use can be corrected or set aside.
const REFUSED = ['withdrawn replaced', 'withdrawn set_aside', 'replaced set_aside', 'set_aside replaced'];

for (const [i, first] of OUT.entries()) for (const second of OUT.slice(i)) {
  test(`a note that is ${first === second ? first : `${first} and ${second}`} is in no read as one in force`, t => {
    for (const ways of first === second ? [[first]] : [[first, second], [second, first]]) {
      // An intention is one from the start.
      if (ways[1] === 'agenda') continue;
      const s = scene(t, ways.includes('agenda'));
      for (const [at, way] of ways.entries()) {
        if (way === 'agenda') continue;
        const leave = () => LEAVE[way](s);
        if (at > 0 && REFUSED.includes(ways.join(' '))) assert.throws(leave, CortexError);
        else leave();
      }
      assert.deepEqual(served(s), [], ways.join(' '));
      const {status, text} = step(s);
      // Asked for by its name, one that is kept is given with what it is. An intention is a note like any other there.
      const [said] = REFUSED.includes(ways.join(' ')) ? ways : OUT.filter(way => ways.includes(way));
      assert.deepEqual([status, text], said === 'agenda' ? ['current', TEXT] : said === 'condition_not_met' ? [said, TEXT] : [said, undefined], ways.join(' '));
      if (!ways.includes('agenda')) assert.notEqual(explained(s), 'current', ways.join(' '));
    }
  });
}

test('a card that waits goes when a note of it is no longer in force, whatever took it out', t => {
  for (const way of OUT) {
    if (way === 'agenda') continue;
    const s = scene(t, false);
    s.tray.propose(s.store, scope, {model: 'invented:1'}, [pair(s)]);
    assert.equal(s.tray.summary(s.store, scope).waiting, 1);
    LEAVE[way](s);
    assert.deepEqual([way, s.tray.summary(s.store, scope).waiting, showBatch(s.tray, s.store, scope, 'same_idea').cards], [way, 0, []]);
  }
});

test('an answer to a card with a note whose condition fell meanwhile changes nothing', t => {
  const s = scene(t, false);
  s.tray.propose(s.store, scope, {model: 'invented:1'}, [pair(s)]);
  const {cards: [card]} = showBatch(s.tray, s.store, scope, 'same_idea');
  LEAVE.condition_not_met(s);
  const {cards} = applyBatch(s.tray, s.store, scope, {schema_version: 1, kind: 'same_idea', batch_hash: batchHash('same_idea', [card.card_hash]),
    cards: [{proposal_id: card.proposal_id, card_hash: card.card_hash, answer: 'keep', record_id: s.note}]});
  assert.deepEqual([cards[0].outcome, step(s).status, s.store.note(scope, s.twin).version], ['not_applied', 'condition_not_met', 1]);
});

test('a card about a note that is no longer in force is counted out when it is proposed, whatever took it out', t => {
  for (const way of OUT) {
    const s = scene(t, way === 'agenda');
    if (way !== 'agenda') LEAVE[way](s);
    const said = s.tray.propose(s.store, scope, {model: 'invented:1'}, [pair(s)]);
    assert.deepEqual([way, said.added, said.not_in_force], [way, [], 1]);
  }
});

test('a criterion answers nothing about a note that is no longer in force, whatever took it out', t => {
  const answers = ({store, note, twin}: Scene, action = 'keep_oldest') => resolution(store, scope,
    [{criterion_id: 'criterion-1', rule: ruleFrom({kind: 'similar', action}), via: 'terminal'}] as unknown as Parameters<typeof resolution>[2],
    {kind: 'similar', reason: 'spacing_or_accents', notes: [note, twin].map(record_id => ({record_id, version: 1})),
      said_by: {source: 'rule', model: null}} as unknown as Parameters<typeof resolution>[3]);
  // The clock may give both the same time, and then none is the oldest.
  const apart = (s: Scene) => {
    const at = (id: string) => String((s.store.note(scope, id) as Json).recorded_at);
    return at(s.note) !== at(s.twin);
  };
  let s = scene(t, false);
  while (!apart(s)) s = scene(t, false);
  assert.deepEqual([answers(s).criteria, answers(s).change?.left], [['criterion-1'], [s.twin]]);
  for (const way of OUT) {
    let out = scene(t, way === 'agenda');
    while (!apart(out)) out = scene(t, way === 'agenda');
    if (way !== 'agenda') LEAVE[way](out);
    // The one that would leave is never the one that a conclusion rests on, which is another reason to answer nothing.
    assert.deepEqual([way, answers(out, way === 'agenda' ? 'keep_newest' : 'keep_oldest')], [way, {criteria: []}]);
  }
});

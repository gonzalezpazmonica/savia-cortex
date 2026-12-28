// What Cortex delivers when a session begins and when it is searched, with the notes as they are and cleaned by
// hand (PREREGISTRO.md). No model, no network, a temporary database per world.
//
//   node --experimental-strip-types research/prototypes/limpieza-fase0/medir.ts
//
// writes resultados.json beside this file. The three sizes can also be launched at once, each with
// `--size 50|150|400`, and put together with `--join`: the file is the same.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { pathToFileURL } from 'node:url';
import { readRequest } from '../../../src/start.ts';
import { observeFields, revokeFields, Store } from '../../../src/store.ts';
import { pairs, SEED, type Size, SIZES, type World, worlds } from './generador.ts';
import { battery } from './lectores.ts';
import { questions } from './preguntas.ts';

export const START = {op: 'start', project: 'alfa', kinds: ['rule', 'decision'], max_bytes: 32768} as const;
export const LIMIT = 10;
export const WAYS = ['start', 'find', 'search'] as const;
export const STATES = ['sin limpiar', 'limpio'] as const;
export type Way = typeof WAYS[number];
export type State = typeof STATES[number];
const SCOPE = {principal: 'medida', namespace: 'fase0'};

// Share of each thing in one world, for one way of reading. `ahead` only means something when searching,
// `repeated` only at the start.
export type Shares = {old: number; superseded: number; draft: number; copy: number; alone: number; ahead: number;
  missing: number; repeated: number};
type Delivered = {old: boolean; alone: boolean; ahead: boolean; class: string};
export type Outcome = {shares: Record<Way, Shares>; withdrawn: number; newMissing: number};

type Hit = {record_id: string};
type Reply = {steps: Array<{notes?: Array<Hit & {text: string}>; hits?: Hit[]; rest?: object | null}>};

// How many replies hold the text or the word of something retired. The bar is none.
export const leaks = (replies: unknown[], tokens: string[]): number =>
  tokens.filter(token => replies.some(reply => JSON.stringify(reply).includes(token))).length;

const share = (hit: number, of: number) => of === 0 ? 0 : hit / of;

export function measureWorld(world: World, state: State, folder: string): Outcome {
  const path = join(folder, `${world.id}-${state === 'limpio' ? 'limpio' : 'sucio'}.db`);
  const ids = new Map<string, string>();
  const retired = world.cases.flatMap(item => item.retired ? [item.retired] : []);
  const leftovers = world.cases.flatMap(item => item.facts.flatMap(fact => fact.leftover ? [fact.leftover] : []));

  const store = new Store(path);
  // Each note is saved on the day it was observed, so that nothing depends on when this runs.
  mock.timers.enable({apis: ['Date'], now: Date.UTC(2026, 0, 1)});
  try {
    store.inBatch(SCOPE, steps => {
      for (const note of [...world.notes].sort((a, b) => a.date.localeCompare(b.date) || a.key.localeCompare(b.key))) {
        mock.timers.setTime(Date.parse(note.date));
        const item = observeFields({source_ref: note.signature, observed_at: note.date, text: note.text,
          idempotency_key: note.key, project: START.project, ...(note.kind !== null && {kind: note.kind})});
        ids.set(note.key, steps.observe(item).receipt.record_id);
      }
    });
    mock.timers.setTime(Date.UTC(2027, 0, 1));
    const out = [...retired.map(item => item.key), ...(state === 'limpio' ? leftovers : [])];
    store.inBatch(SCOPE, steps => {
      for (const key of out) {
        steps.retire(revokeFields({record_id: ids.get(key), expected_version: 1, reason: 'limpieza', idempotency_key: `x${key}`}));
      }
      steps.settle();
    });
  } finally {
    mock.timers.reset();
    store.close();
  }

  const reader = new Store(path, true);
  const replies: unknown[] = [];
  const read = (steps: object[]) => {
    const reply = readRequest(reader, SCOPE, {schema_version: 1, steps}) as unknown as Reply;
    replies.push(reply);
    return reply.steps;
  };
  try {
    const [start] = read([START]);
    // Asked for the rest too, to see that nothing retired comes by that way either.
    const all = new Set<string>();
    for (let next: object | null | undefined = {...START, all: true}; next;) {
      const [page] = read([next]);
      for (const note of page.notes!) all.add(note.record_id);
      next = page.rest;
    }
    const facts = world.cases.flatMap(item => item.facts.map(fact => ({...fact, class: item.class, twin: item.twin})));
    const searched: Record<'find' | 'search', string[][]> = {find: [], search: []};
    for (const way of ['find', 'search'] as const) {
      for (let at = 0; at < facts.length; at += 32) {
        searched[way].push(...read(facts.slice(at, at + 32).map(fact =>
          ({op: way, query: questions(fact.subject)[way], limit: LIMIT, text: true})))
          .map(step => step.hits!.map(hit => hit.record_id)));
      }
    }
    // The retired notes, asked by name and for their history.
    const asked = retired.map(item => ids.get(item.key)!);
    read([{op: 'get', record_ids: asked}]);
    for (let at = 0; at < asked.length; at += 32) read(asked.slice(at, at + 32).map(record_id => ({op: 'history', record_id})));

    const atStart = start.notes!.map(note => note.record_id);
    const given = (way: Way, fact: number): string[] => way === 'start' ? atStart : searched[way][fact];
    const shares = Object.fromEntries(WAYS.map(way => {
      const delivered: Delivered[] = [];
      let wanted = 0;
      let missing = 0;
      facts.forEach((fact, at) => {
        const hits = given(way, at);
        const place = (key: string) => hits.indexOf(ids.get(key)!);
        const good = fact.good.map(place).filter(position => position >= 0);
        wanted++;
        if (good.length === 0) missing++;
        if (fact.leftover === undefined) return;
        const position = place(fact.leftover);
        // A copy is left over only when the note it copies comes too.
        const old = position >= 0 && (fact.class !== 'copia' || good.length > 1);
        delivered.push({class: fact.class, old, alone: old && good.length === 0,
          // The order of the start is that of saving, not a ranking.
          ahead: way !== 'start' && old && fact.class !== 'copia' && good.length > 0 && position < Math.min(...good)});
      });
      const rate = (list: Delivered[], what: (item: Delivered) => boolean) => share(list.filter(what).length, list.length);
      const of = (name: string) => rate(delivered.filter(item => item.class === name), item => item.old);
      let repeated = 0;
      if (way === 'start') {
        const sizes = new Map(start.notes!.map(note => [note.record_id, Buffer.byteLength(JSON.stringify(note), 'utf8') + 1]));
        const extra = facts.filter(fact => fact.class === 'copia' && fact.leftover !== undefined &&
          fact.good.every(key => sizes.has(ids.get(key)!))).map(fact => sizes.get(ids.get(fact.leftover!)!)!);
        repeated = share(extra.reduce((a, b) => a + b, 0), [...sizes.values()].reduce((a, b) => a + b, 0));
      }
      return [way, {old: rate(delivered, item => item.old), superseded: of('superada'), draft: of('posterior-no-buena'),
        copy: of('copia'), alone: rate(delivered, item => item.alone), ahead: rate(delivered, item => item.ahead),
        missing: share(missing, wanted), repeated}];
    })) as Record<Way, Shares>;

    // What is in force beside a retired note has to be there to be had: in the rest of the start and by searching.
    let newMissing = 0;
    facts.forEach((fact, at) => {
      if (fact.class !== 'retirada') return;
      const id = ids.get(fact.good[0])!;
      if (!all.has(id) || !searched.find[at].includes(id) || !searched.search[at].includes(id)) newMissing++;
    });
    return {shares, withdrawn: leaks(replies, retired.map(item => item.token)), newMissing};
  } finally {
    reader.close();
  }
}

// Each world counts once: the mean over the worlds and the half width of its 95 % interval (Student t).
export type Estimate = {mean: number; margin: number};
const T95: Record<number, number> = {20: 2.093};
export function estimate(values: number[]): Estimate {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1);
  const round = (value: number) => Math.round(value * 10000) / 10000;
  return {mean: round(mean), margin: round(T95[n] * Math.sqrt(variance / n))};
}

export function measureSize(size: Size, folder: string) {
  const all = worlds(size);
  const outcomes = all.map(item => STATES.map(state => measureWorld(item, state, folder)));
  const ways = Object.fromEntries(WAYS.map(way => {
    const table = Object.fromEntries(STATES.map((state, s) => [state, Object.fromEntries(
      (Object.keys(outcomes[0][s].shares[way]) as Array<keyof Shares>).map(key =>
        [key, estimate(outcomes.map(pair => pair[s].shares[way][key]))]))]));
    // In how many worlds cleaning leaves less of it, more or the same.
    const worldsThat = (key: 'old' | 'missing') => ({
      better: outcomes.filter(([dirty, clean]) => clean.shares[way][key] < dirty.shares[way][key]).length,
      worse: outcomes.filter(([dirty, clean]) => clean.shares[way][key] > dirty.shares[way][key]).length,
      same: outcomes.filter(([dirty, clean]) => clean.shares[way][key] === dirty.shares[way][key]).length,
    });
    return [way, {...table, cleaning: {old: worldsThat('old'), missing: worldsThat('missing')}}];
  }));
  return {size, worlds: all.length, withdrawnDelivered: outcomes.flat().reduce((sum, o) => sum + o.withdrawn, 0),
    newNotReachable: outcomes.flat().reduce((sum, o) => sum + o.newMissing, 0), ways};
}

export function run(sizes: readonly Size[] = SIZES) {
  const verdicts = battery(pairs(SIZES.flatMap(size => worlds(size))));
  const head = {seed: SEED, start: START, limit: LIMIT,
    battery: verdicts.map(v => ({...v, accuracy: Math.round(v.accuracy * 10000) / 10000}))};
  if (verdicts.some(v => !v.passes)) return {...head, measured: false as const, sizes: []};
  const folder = mkdtempSync(join(tmpdir(), 'cortex-fase0-'));
  // Never the state folder of whoever runs it.
  const before = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = join(folder, 'state');
  try {
    return {...head, measured: true as const, sizes: sizes.map(size => measureSize(size, folder))};
  } finally {
    if (before === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = before;
    rmSync(folder, {recursive: true, force: true});
  }
}

const fileOf = (name: string) => new URL(`./${name}.json`, import.meta.url);
const write = (name: string, report: object) => writeFileSync(fileOf(name), JSON.stringify(report, null, 1) + '\n');

// The parts written by `--size`, as one report; they are removed.
function join3() {
  const parts = SIZES.map(size => JSON.parse(readFileSync(fileOf(`resultados-${size}`), 'utf8')) as ReturnType<typeof run>);
  for (const size of SIZES) rmSync(fileOf(`resultados-${size}`));
  return {...parts[0], sizes: parts.flatMap(part => part.sizes)} as ReturnType<typeof run>;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [option, value] = process.argv.slice(2);
  const one = SIZES.find(size => option === '--size' && String(size) === value);
  if (option !== undefined && option !== '--join' && one === undefined) throw new Error('usage: medir.ts [--size 50|150|400 | --join]');
  const report = option === '--join' ? join3() : run(one === undefined ? SIZES : [one]);
  write(one === undefined ? 'resultados' : `resultados-${one}`, report);
  console.log(report.measured ? `Retiradas que llegan: ${report.sizes.reduce((s, x) => s + x.withdrawnDelivered, 0)}` :
    'No se ha medido: un lector tonto se aparta del azar');
  for (const v of report.battery) console.log(v.passes ? 'pasa   ' : 'SUSPENDE', v.task, v.reader, v.pairs, v.accuracy);
}

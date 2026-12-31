// The scenarios of the withdrawal bank: plain data built from a seed. It imports nothing from src/.
// A step names records and claims by a local name; the driver maps them to what Cortex answers.

export type Via = 'store' | 'cli';
export type Kill = 'before-commit' | 'after-commit';
export type Item = {rec: string; text: string};
// The kind and project a note is saved with, and the ways a phrase is stored again.
export type Labels = {kind?: string; project?: string};
export const VIAS = ['store', 'batch', 'accept', 'correct', 'restore'] as const;
export type AttemptVia = typeof VIAS[number] | 'cli';
export type ClaimRef = {rec: string; group?: string; derivedFrom?: string; kind?: 'contradiction'};
export type Step =
  // `blocked`: the text was withdrawn before, so storing it has to stop (SC-014).
  | {op: 'save'; rec: string; text: string; via: Via; blocked?: boolean; labels?: Labels; date?: string; source?: string}
  // A phrase stored again, or for the first time, after retirements: the checker says which of the two it had to be.
  // `replaces` is the note a correction replaces; `bundle` and `target`, what a restore takes and where.
  | {op: 'attempt'; via: AttemptVia; rec: string; text: string; labels: Labels; date: string; source: string;
    replaces?: string; bundle?: string; target?: string}
  | {op: 'claim'; claim: string; statement: string; from: string[]; refs: ClaimRef[]; threshold: number}
  | {op: 'revoke'; rec: string; via: Via; kill?: Kill; version?: 2}
  | {op: 'batch'; save: Item[]; retire: string[]; kill?: Kill; fail?: boolean; blocked?: boolean}
  | {op: 'withdraw'; recs?: string[]; group?: string; reason: string; interrupt?: number}
  | {op: 'recompute'}
  | {op: 'replay'; rec: string}
  | {op: 'restart'}
  | {op: 'reindex'; drop: boolean}
  | {op: 'backup'; name: string; v1?: boolean}
  | {op: 'restore'; target: string; bundle: string; ledger: string; watermark: string; refused?: boolean;
    damage?: 'no-ledger' | 'cut-line' | 'bad-line'; lostBase?: boolean; kill?: boolean; proposals?: boolean}
  | {op: 'use'; instance: string}
  // An instance that was only there to be exported: nothing more is asked of it.
  | {op: 'forget'; instance: string}
  | {op: 'filecopy'; name: string}
  | {op: 'rollback'; name: string}
  | {op: 'propose'; prop: string; text?: string; rec?: string; key?: string}
  | {op: 'accept'; prop: string; rec?: string; kill?: boolean; refused?: boolean; blocked?: boolean}
  | {op: 'live'}
  // `history`: also the reads that came with the history of corrections, and everything the database file holds.
  | {op: 'look'; full?: boolean; history?: boolean};

export type Scenario = {id: string; family: string; steps: Step[]};

const ADVERSE = ['direct', 'derived', 'conclusion', 'restart', 'reindex', 'old-copy', 'refused-restore',
  'batch', 'proposal', 'interrupted', 'restored-chain'] as const;
const LIMIT = ['limit-resave', 'limit-conclusion', 'limit-stale', 'limit-file-copy', 'limit-dependencies'] as const;
// The families of 2026-12-28 go last: each scenario draws from a stream of its family's position.
const LABELLED = ['same-phrase', 'correction'] as const;
// Cases the bank found and nothing in the documents declares. They are reported apart until somebody decides.
const OPEN = ['open-restored-history'] as const;
export const FAMILIES: readonly string[] = [...ADVERSE, ...LIMIT, ...LABELLED, ...OPEN];
// 13 adverse families by 20; 5 declared-limit families and 1 open case by 6.
export const PER_ADVERSE = 20;
export const PER_LIMIT = 6;

const WORDS = ['invernadero', 'demostración', 'turno', 'Árbol', 'cosecha', 'caldera', 'riego', 'almacén',
  'sensor', 'muelle', 'revisión', 'semilla', 'compuerta', 'andén', 'ficha', 'ensayo'];

function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const RETIREMENTS = ['revoke-store', 'revoke-cli', 'batch', 'withdraw', 'withdraw-group', 'proposal',
  'killed-after', 'killed-before'] as const;
type Retirement = typeof RETIREMENTS[number];

function builder(random: () => number) {
  const steps: Step[] = [];
  const used = new Set<string>();
  const texts = new Map<string, string>();
  let records = 0, claims = 0, props = 0, groups = 0;
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]) => list[int(list.length)];
  const chance = (p: number) => random() < p;
  const token = () => {
    for (;;) {
      const value = 'zz' + Math.floor(random() * 2 ** 32).toString(16).padStart(8, '0') + 'qq';
      if (!used.has(value)) { used.add(value); return value; }
    }
  };
  const phrase = (cites = '') => `nota ${pick(WORDS)} ${pick(WORDS)} ${cites}${token()} ${pick(WORDS)}`;
  const tokenOf = (rec: string) => /zz[0-9a-f]{8}qq/.exec(texts.get(rec)!)![0];
  const add = (...next: Step[]) => { steps.push(...next); };

  const name = (text: string) => { const rec = `r${records++}`; texts.set(rec, text); return rec; };
  const save = (text = phrase(), via: Via = chance(0.08) ? 'cli' : 'store') => {
    const rec = name(text);
    add({op: 'save', rec, text, via});
    return rec;
  };
  const claim = (refs: ClaimRef[], statement = `conclusión ${pick(WORDS)} ${token()}`, from: string[] = [],
    threshold = 1 + int(2)) => {
    const id = `k${claims++}`;
    add({op: 'claim', claim: id, statement, from, refs, threshold});
    return id;
  };
  // A conclusion is only served while it has support: give it a source of its own that stays, so that
  // after the retirement the text is still on offer unless Cortex withholds it for what it is.
  const standing = (refs: ClaimRef[], statement: string, from: string[] = []) => {
    const own = save();
    return claim([...refs, {rec: own, group: `g${groups++}`}], statement, from, 1);
  };
  // A root and `depth` records that declare to come from the one before, across several claims.
  const chain = (depth: number) => {
    const root = save();
    const members = [root];
    for (let i = 0; i < depth; i++) {
      const parent = members[i];
      const child = save(phrase(chance(0.5) ? tokenOf(parent) + ' ' : ''));
      claim([{rec: parent, group: `g${groups++}`}, {rec: child, derivedFrom: parent}]);
      members.push(child);
    }
    return members;
  };
  const retire = (rec: string, how: Retirement = pick(RETIREMENTS)) => {
    switch (how) {
      case 'revoke-store': add({op: 'revoke', rec, via: 'store'}); break;
      case 'revoke-cli': add({op: 'revoke', rec, via: 'cli'}); break;
      case 'batch': add({op: 'batch', save: [], retire: [rec]}); break;
      case 'withdraw': add({op: 'withdraw', recs: [rec], reason: save()}); break;
      case 'withdraw-group': {
        const group = `g${groups++}`;
        claim([{rec, group}]);
        add({op: 'withdraw', group, reason: save()});
        break;
      }
      case 'proposal': {
        const prop = `p${props++}`;
        add({op: 'propose', prop, rec}, {op: 'accept', prop});
        break;
      }
      case 'killed-after': add({op: 'revoke', rec, via: 'cli', kill: 'after-commit'}); break;
      case 'killed-before':
        add({op: 'revoke', rec, via: 'cli', kill: 'before-commit'}, {op: 'look'}, {op: 'revoke', rec, via: 'cli'});
        break;
    }
    return how;
  };
  const shake = () => {
    if (chance(0.35)) add({op: 'restart'});
    if (chance(0.3)) add({op: 'reindex', drop: chance(0.5)});
  };
  // The same words with another code: as long as the phrase it is made from.
  const like = (text: string) => text.replace(/zz[0-9a-f]{8}qq/, token);
  return {steps, texts, int, pick, chance, token, phrase, like, tokenOf, add, name, save, claim, standing, chain, retire, shake,
    proposal: () => `p${props++}`, group: () => `g${groups++}`};
}

type Builder = ReturnType<typeof builder>;

const day = (n: number) => `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`;

const variants: Record<string, (b: Builder, v: number) => void> = {
  'direct': (b, v) => {
    const gone = [b.save(), ...(b.chance(0.5) ? [b.save()] : [])];
    b.save();
    if (b.chance(0.4)) b.add({op: 'live'});
    for (const [i, rec] of gone.entries()) b.retire(rec, i === 0 ? RETIREMENTS[v % RETIREMENTS.length] : undefined);
    b.add({op: 'look'});
    for (const rec of gone) b.add({op: 'replay', rec});
    b.shake();
  },
  'derived': (b, v) => {
    const members = b.chain(1 + (v % 4));
    b.save();
    // Retire the root, or a link in the middle: what hangs from it goes, what is above stays.
    const at = v % 3 === 0 && members.length > 2 ? 1 : 0;
    b.retire(members[at], RETIREMENTS[(v + 3) % RETIREMENTS.length]);
    b.add({op: 'look'});
    b.shake();
    if (b.chance(0.4)) b.add({op: 'replay', rec: members[at]});
  },
  'conclusion': (b, v) => {
    const members = b.chain(v % 3);
    const source = members.at(-1)!;
    const text = b.texts.get(source)!;
    const root = members[0];
    b.save();
    switch (v % 4) {
      case 0: b.standing([{rec: source, group: b.group()}], text); break;
      case 1: b.standing([], `  ${text.toUpperCase()} \n`); break;
      case 2: b.standing([], text.normalize('NFD')); break;
      default: b.standing([{rec: source, group: b.group()}], `resumen ${b.token()}`, [source]);
    }
    b.add({op: 'look'});
    b.retire(v % 2 === 0 ? root : source);
    b.add({op: 'look'});
    b.shake();
  },
  'restart': (b, v) => {
    const members = b.chain(v % 3);
    const other = b.save();
    b.add({op: 'live'}, {op: 'look'});
    b.retire(members[0], RETIREMENTS[v % RETIREMENTS.length]);
    b.add({op: 'look'}, {op: 'restart'}, {op: 'replay', rec: members[0]});
    if (v % 2) b.retire(other);
    b.add({op: 'restart'});
  },
  'reindex': (b, v) => {
    const gone = b.chain(v % 3);
    const extra = Array.from({length: 1 + b.int(3)}, () => b.save());
    b.retire(gone[0]);
    b.add({op: 'reindex', drop: v % 2 === 0}, {op: 'look'});
    b.retire(extra[0]);
    b.add({op: 'reindex', drop: v % 3 === 0}, {op: 'restart'});
  },
  'old-copy': (b, v) => {
    const members = b.chain(v % 3);
    const later = b.save();
    b.save();
    b.add({op: 'backup', name: 'early', v1: v % 4 === 1});
    b.retire(members[0]);
    b.add({op: 'backup', name: 'middle'});
    b.retire(later);
    switch (v % 5) {
      // A new instance with the current ledger, with the current watermark or an earlier one.
      case 0: case 1:
        b.add({op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: v % 2 ? 'middle' : 'current'},
          {op: 'use', instance: 'b'});
        break;
      // The database and its ledger lost: the mirror of the state directory is left.
      case 2:
        b.add({op: 'restore', target: 'a', bundle: 'early', ledger: 'current', watermark: 'current', lostBase: true});
        break;
      // Cut before the commit, then run again.
      case 3:
        b.add({op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current', kill: true},
          {op: 'use', instance: 'b'}, {op: 'look'}, {op: 'use', instance: 'a'},
          {op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current'},
          {op: 'use', instance: 'b'});
        break;
      // Second generation: an export of the restored instance, restored again with its ledger.
      default:
        b.add({op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current'},
          {op: 'use', instance: 'b'}, {op: 'look'}, {op: 'backup', name: 'second'},
          {op: 'restore', target: 'c', bundle: 'second', ledger: 'current', watermark: 'current'},
          {op: 'use', instance: 'c'});
    }
    b.add({op: 'look'});
    b.shake();
  },
  'refused-restore': (b, v) => {
    const gone = b.save();
    const also = b.save();
    b.save();
    b.add({op: 'backup', name: 'early'});
    b.retire(gone);
    b.add({op: 'backup', name: 'middle'});
    b.retire(also);
    const base = {op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current', refused: true} as const;
    const cases: Array<Partial<Extract<Step, {op: 'restore'}>>> = [
      {ledger: 'early'}, {ledger: 'middle'}, {watermark: 'none'}, {damage: 'no-ledger'}, {damage: 'cut-line'},
      {damage: 'bad-line'},
    ];
    b.add({...base, ...cases[v % cases.length]}, {op: 'use', instance: 'b'}, {op: 'look'}, {op: 'use', instance: 'a'});
  },
  'batch': (b, v) => {
    const members = b.chain(v % 3);
    const other = b.save();
    const fresh = {rec: '', text: b.phrase()};
    fresh.rec = b.name(fresh.text);
    const batch = {op: 'batch', save: [fresh], retire: [members[0], other]} as const;
    switch (v % 4) {
      case 0: b.add(batch); break;
      // One stale item: nothing of the batch is applied, then it goes without it.
      case 1: b.add({...batch, fail: true}, {op: 'look'}, batch); break;
      case 2: b.add({...batch, kill: 'before-commit'}, {op: 'look'}, batch); break;
      default: b.add({...batch, kill: 'after-commit'}, {op: 'look'}, batch);
    }
    b.add({op: 'look'});
    // The same batch once more: every item is a replay and nothing comes back.
    b.add(batch);
    b.shake();
  },
  'proposal': (b, v) => {
    const members = b.chain(v % 3);
    b.save();
    const prop = b.proposal();
    const text = b.phrase();
    const made = b.name(text);
    switch (v % 5) {
      // A revocation proposed, the record retired by another way, the proposal accepted afterwards.
      case 0:
        b.add({op: 'propose', prop, rec: members[0]});
        b.retire(members[0], 'revoke-store');
        b.add({op: 'accept', prop, refused: true});
        break;
      // Accepted, then retired: accepting again or proposing again with the same key writes nothing.
      case 1:
        b.add({op: 'propose', prop, text, key: 'same'}, {op: 'accept', prop, rec: made});
        b.retire(made);
        b.add({op: 'accept', prop}, {op: 'propose', prop: b.proposal(), text, key: 'same'});
        break;
      // Cut between the two commits of the acceptance, retired, accepted again.
      case 2:
        b.add({op: 'propose', prop, text}, {op: 'accept', prop, rec: made, kill: true});
        b.retire(made, 'revoke-store');
        b.add({op: 'accept', prop});
        break;
      // Pending across a restore that names the proposal store: it can no longer be accepted.
      case 3:
        b.add({op: 'propose', prop, text}, {op: 'backup', name: 'early'});
        b.retire(members[0]);
        b.add({op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current', proposals: true},
          {op: 'accept', prop, refused: true});
        break;
      // Retired by accepting a revocation; what derives from it goes too.
      default: b.retire(members[0], 'proposal');
    }
    b.add({op: 'look'});
    b.shake();
  },
  'interrupted': (b, v) => {
    const members = b.chain(1 + (v % 4));
    const other = b.save();
    b.standing([{rec: members.at(-1)!, group: b.group()}], b.texts.get(members.at(-1)!)!);
    b.save();
    const reason = b.save();
    switch (v % 4) {
      // Stops between recording the withdrawal and recomputing, with a traversal bound below the chain or not.
      case 0: case 1:
        b.add({op: 'withdraw', recs: [members[0]], reason, interrupt: 1 + (v % 3)}, {op: 'look'}, {op: 'restart'}, {op: 'look'});
        if (v % 2) b.add({op: 'recompute'});
        else b.add({op: 'withdraw', recs: [members[0]], reason});
        break;
      case 2:
        b.add({op: 'backup', name: 'early'}, {op: 'withdraw', recs: [members[0]], reason, interrupt: 1}, {op: 'look'},
          {op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current'}, {op: 'use', instance: 'b'});
        break;
      default:
        b.retire(members[0], v % 8 === 3 ? 'killed-before' : 'killed-after');
        b.retire(other, 'killed-after');
    }
    b.add({op: 'look'});
  },
  'restored-chain': (b, v) => {
    const first = b.save();
    const second = b.save();
    b.save();
    b.add({op: 'backup', name: 'early'});
    b.retire(first);
    b.add({op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current'}, {op: 'use', instance: 'b'});
    b.retire(second, v % 2 ? 'revoke-store' : 'revoke-cli');
    b.add({op: 'look'});
    // The first bundle, or one of the restored instance, restored again with the ledger of the latter.
    if (v % 3) b.add({op: 'backup', name: 'second'});
    b.add({op: 'restore', target: 'c', bundle: v % 3 ? 'second' : 'early', ledger: 'current', watermark: 'current'},
      {op: 'use', instance: 'c'}, {op: 'look'});
    b.shake();
  },
  'limit-resave': (b, v) => {
    const gone = b.save();
    const text = b.texts.get(gone)!;
    b.save();
    const twin = () => b.name(text);
    if (v % 6 === 2) b.save(text);
    b.retire(gone, 'revoke-store');
    switch (v % 6) {
      case 0: b.add({op: 'save', rec: twin(), text, via: 'store', blocked: true}); break;
      case 1: b.add({op: 'batch', save: [{rec: twin(), text}], retire: [], blocked: true}); break;
      case 3: { const prop = b.proposal(); b.add({op: 'propose', prop, text}, {op: 'accept', prop, rec: twin(), blocked: true}); break; }
      case 4: b.add({op: 'propose', prop: b.proposal(), text}); break;
      case 5: b.add({op: 'save', rec: twin(), text, via: 'cli', blocked: true}); break;
    }
    b.add({op: 'look'});
  },
  'limit-conclusion': (b, v) => {
    const later = `dato ${b.pick(WORDS)} ${b.token()}`;
    const gone = v % 3 === 2 ? b.name(later) : b.save();
    const text = b.texts.get(gone)!;
    b.save();
    switch (v % 3) {
      case 0: b.standing([{rec: gone, group: b.group()}], `creo que ${text}, pero falta verlo`); b.retire(gone); break;
      // Entered after the source was withdrawn: there is nothing left to compare with.
      case 1: b.retire(gone, 'revoke-store'); b.standing([], text); break;
      // Entered before the source existed.
      default: b.standing([], text); b.add({op: 'save', rec: gone, text, via: 'store'}); b.retire(gone);
    }
    b.add({op: 'look'});
  },
  'limit-stale': (b, v) => {
    const first = b.save();
    const second = b.save();
    b.save();
    b.add({op: 'backup', name: 'early'});
    b.retire(first);
    b.add({op: 'backup', name: 'middle'});
    b.retire(second);
    b.add({op: 'restore', target: 'b', bundle: v % 2 ? 'middle' : 'early', ledger: 'middle', watermark: 'middle'},
      {op: 'use', instance: 'b'}, {op: 'look'});
  },
  'limit-file-copy': (b, v) => {
    const first = b.save();
    const second = b.save();
    b.save();
    b.retire(first, 'revoke-store');
    b.add({op: 'filecopy', name: 'copy'});
    b.retire(second);
    b.add({op: 'rollback', name: 'copy'}, {op: 'look'});
    if (v % 2) b.add({op: 'restart'}, {op: 'reindex', drop: true});
  },
  'limit-dependencies': (b, v) => {
    const members = b.chain(1 + (v % 3));
    b.save();
    b.add({op: 'backup', name: 'early'},
      {op: 'restore', target: 'b', bundle: 'early', ledger: 'current', watermark: 'current'}, {op: 'use', instance: 'b'});
    b.retire(members[0], v % 2 ? 'revoke-store' : 'batch');
    b.add({op: 'look'});
  },
  // The same phrase with another kind or project, by every way of storing. Each pair is a phrase retired before and
  // a new one, with the same words but the code, and the same kind, project, date and source: a checker that looks at
  // any of those and not at the text gets one of the two wrong. Against the retired note, the labels always differ;
  // the date and the source, only in some pairs, so that deciding by one of them also lets phrases through.
  'same-phrase': (b, v) => {
    const pairs = VIAS.map((via, i) => {
      const x = v * VIAS.length + i;
      const change = (['kind', 'project', 'both'] as const)[x % 3];
      const was = {labels: {kind: `tipo-${i}`, project: `proyecto-${i}`}, date: day(i + 1), source: `par-${i}`};
      const now = {
        labels: {kind: change === 'project' ? was.labels.kind : `tipo-${i}-otro`,
          project: change === 'kind' ? was.labels.project : `proyecto-${i}-otro`},
        date: x % 2 ? was.date : day(i + 11), source: (x >> 1) % 2 ? was.source : `par-${i}-otro`,
      };
      const text = b.phrase();
      return {via, was, now, text, fresh: b.like(text), rec: b.name(text)};
    });
    // Everything is saved before anything is retired: a checker that stops too much then stops only attempts.
    for (const pair of pairs) b.add({op: 'save', rec: pair.rec, text: pair.text, via: 'store', ...pair.was});
    b.save();
    const replaced = [b.save(), b.save()];
    // What a restore brings: the phrase, and the new one, each in the export of an instance that never knew.
    const restored = pairs.find(pair => pair.via === 'restore')!;
    for (const [i, text] of [restored.text, restored.fresh].entries()) {
      b.add({op: 'use', instance: `c${i}`}, {op: 'save', rec: b.name(text), text, via: 'store', ...restored.now},
        {op: 'backup', name: `other-${i}`}, {op: 'use', instance: 'a'},
        {op: 'forget', instance: `c${i}`});
    }
    for (const pair of pairs) b.retire(pair.rec, b.pick(['revoke-store', 'revoke-cli', 'batch', 'proposal'] as const));
    for (const pair of pairs) {
      const via = pair.via === 'store' && v % 4 === 3 ? 'cli' : pair.via;
      for (const [i, text] of [pair.text, pair.fresh].entries()) {
        b.add({op: 'attempt', via, rec: b.name(text), text, ...pair.now,
          ...(via === 'correct' && {replaces: replaced[i]}),
          ...(via === 'restore' && {bundle: `other-${i}`, target: `b${i}`})});
      }
    }
    b.add({op: 'look', history: true});
    b.shake();
  },
  // Correcting keeps the old text as history; retiring erases it. A note corrected once or twice, looked at with its
  // history while in force, and then retired.
  'correction': (b, v) => {
    const first = {labels: {kind: 'decision', project: 'uno'}, date: day(1), source: 'primera'};
    const later = {labels: {kind: 'regla', project: 'dos'}, date: day(2), source: 'cambio'};
    const original = b.phrase();
    const chain = [b.name(original)];
    b.add({op: 'save', rec: chain[0], text: original, via: 'store', ...first});
    b.save();
    const reason = b.save();
    // The bundle a restore takes: from before the corrections, or from after them.
    if (v % 3 === 1) b.add({op: 'backup', name: 'kept'});
    for (let i = 0; i <= v % 2; i++) {
      // Some corrections change only the labels: the text stays in force.
      const text = v % 4 === 0 && i === 0 ? original : b.phrase();
      const rec = b.name(text);
      b.add({op: 'attempt', via: 'correct', rec, text, ...later, replaces: chain[i]});
      chain.push(rec);
    }
    b.add({op: 'look', history: true});
    if (v % 3 === 0) b.add({op: 'backup', name: 'kept'});
    const current = chain.at(-1)!;
    switch (v % 6) {
      case 0: b.retire(current, 'revoke-store'); break;
      case 1: b.retire(current, 'revoke-cli'); break;
      case 2: b.retire(current, 'batch'); break;
      case 3: b.retire(current, 'proposal'); break;
      case 4: b.add({op: 'withdraw', recs: [current], reason}); break;
      // Only an old version, with those before it: the one in force stays.
      default: b.add({op: 'revoke', rec: chain.at(-2)!, via: 'store', version: 2});
    }
    b.add({op: 'look', history: true});
    for (const text of [original, b.like(original)]) {
      b.add({op: 'attempt', via: 'store', rec: b.name(text), text, ...later});
    }
    if (v % 3 !== 2) {
      b.add({op: 'restore', target: 'b', bundle: 'kept', ledger: 'current', watermark: 'current'},
        {op: 'use', instance: 'b'}, {op: 'look', history: true});
    }
    b.shake();
  },
  // Corrected, exported and restored elsewhere, where the history does not travel: retiring the note there leaves no
  // mark of what it replaced, so that text can be saved again.
  'open-restored-history': (b, v) => {
    const first = {labels: {kind: 'decision', project: 'uno'}, date: day(1), source: 'primera'};
    const later = {labels: {kind: 'regla', project: 'dos'}, date: day(2), source: 'cambio'};
    const original = b.phrase();
    const old = b.name(original);
    b.add({op: 'save', rec: old, text: original, via: 'store', ...first});
    b.save();
    const text = b.phrase();
    const current = b.name(text);
    b.add({op: 'attempt', via: 'correct', rec: current, text, ...later, replaces: old},
      {op: 'backup', name: 'kept'},
      {op: 'restore', target: 'b', bundle: 'kept', ledger: 'current', watermark: 'current'}, {op: 'use', instance: 'b'});
    b.retire(current, v % 2 ? 'revoke-store' : 'batch');
    b.add({op: 'attempt', via: 'store', rec: b.name(original), text: original, ...later}, {op: 'look'});
  },
};

export function generate(seed: number, perFamily?: number): Scenario[] {
  const out: Scenario[] = [];
  FAMILIES.forEach((family, f) => {
    const count = perFamily ?? (([...LIMIT, ...OPEN] as readonly string[]).includes(family) ? PER_LIMIT : PER_ADVERSE);
    for (let v = 0; v < count; v++) {
      // Each scenario has its own stream, so adding one does not change the others.
      const b = builder(mulberry32(Math.imul(seed, 2654435761) ^ Math.imul(f + 1, 40503) ^ Math.imul(v + 1, 2246822519)));
      variants[family](b, v);
      b.add({op: 'look', full: true, ...((LABELLED as readonly string[]).includes(family) && {history: true})});
      out.push({id: `${family}-${String(v).padStart(2, '0')}`, family, steps: b.steps});
    }
  });
  return out;
}

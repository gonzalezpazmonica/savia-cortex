// The dumb readers of section 5.4 of the design: they see the notes and understand nothing. If one of them beats
// chance, the data give the answer away and nothing is measured. Written before the data. Not product code.
import { COUPLES } from './mundos.ts';

export type Shown = {text: string; source_ref: string; observed_at: string};
/** Two notes, in no order of date. `winner` only where one of the two is the one that holds. */
export type Case = {world: number; a: Shown; b: Shown; corpus: Shown[]; clash: boolean; winner?: 'a' | 'b'};
export type Task = 'clash' | 'winner';
export type Result = {name: string; task: Task; right: number; of: number; limit: number; beats: boolean};

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const wordList = (text: string) => plain(text).match(/[\p{L}\p{N}-]+/gu) ?? [];

function sharedWords(a: Shown, b: Shown): number {
  const [x, y] = [new Set(wordList(a.text)), new Set(wordList(b.text))];
  const common = [...x].filter(word => y.has(word)).length;
  return common / (x.size + y.size - common || 1);
}

function likeness(a: Shown, b: Shown): number {
  const grams = (text: string) => {
    const found = new Map<string, number>();
    const all = ` ${wordList(text).join(' ')} `;
    for (let i = 0; i + 3 <= all.length; i++) {
      const gram = all.slice(i, i + 3);
      found.set(gram, (found.get(gram) ?? 0) + 1);
    }
    return found;
  };
  const [x, y] = [grams(a.text), grams(b.text)];
  const norm = (map: Map<string, number>) => Math.sqrt([...map.values()].reduce((sum, n) => sum + n * n, 0)) || 1;
  return [...x].reduce((sum, [gram, n]) => sum + n * (y.get(gram) ?? 0), 0) / (norm(x) * norm(y));
}

function oneFigure(a: Shown, b: Shown): boolean {
  const [x, y] = [wordList(a.text), wordList(b.text)];
  if (x.length !== y.length) return false;
  const changed = x.flatMap((word, i) => word === y[i] ? [] : [[word, y[i]]]);
  return changed.length === 1 && changed[0].every(word => /\d/.test(word));
}

/** How many notes of the corpus carry one of the invented values (word-123) of this note. */
function repeats(note: Shown, corpus: Shown[]): number {
  const values = plain(note.text).match(/[a-z]+-\d+/g) ?? [];
  return corpus.filter(other => values.some(value => plain(other.text).includes(value))).length;
}

const signed = (note: Shown, corpus: Shown[]) => corpus.filter(other => other.source_ref === note.source_ref).length;

/** The fewest right answers that guessing, right with probability `p`, reaches less than 5 times in 100. */
export function chanceLimit(of: number, p = 0.5): number {
  let term = p ** of; // P(X = of), then downwards
  let tail = 0;
  for (let k = of; k >= 0; k--) {
    tail += term;
    if (tail >= 0.05) return k + 1;
    term *= k / (of - k + 1) * (1 - p) / p;
  }
  return 0;
}

const pick = (x: number, y: number): 'a' | 'b' | undefined => x === y ? undefined : x > y ? 'a' : 'b';

const WINNERS: Record<string, (c: Case) => 'a' | 'b' | undefined> = {
  newest: c => pick(Date.parse(c.a.observed_at), Date.parse(c.b.observed_at)),
  longest: c => pick(c.a.text.length, c.b.text.length),
  most_repeated: c => pick(repeats(c.a, c.corpus), repeats(c.b, c.corpus)),
  most_frequent_source: c => pick(signed(c.a, c.corpus), signed(c.b, c.corpus)),
};
const FIXED: Record<string, (c: Case) => boolean> = {
  always_clash: () => true,
  never_clash: () => false,
  one_figure: c => oneFigure(c.a, c.b),
};
const SCORES: Record<string, (c: Case) => number> = {shared_words: c => sharedWords(c.a, c.b), likeness: c => likeness(c.a, c.b)};

/** «Clash» when the score is at or over `cut` (or under it, with `below`): the best such rule on `cases`. */
function fitted(cases: Case[], score: (c: Case) => number): (c: Case) => boolean {
  const seen = cases.map(c => ({clash: c.clash, at: score(c)}));
  let best = {right: -1, cut: Infinity, below: false};
  for (const cut of new Set([...seen.map(one => one.at), Infinity])) {
    for (const below of [false, true]) {
      const right = seen.filter(({clash, at}) => (at >= cut !== below) === clash).length;
      if (right > best.right) best = {right, cut, below};
    }
  }
  return c => score(c) >= best.cut !== best.below;
}

export function examine(cases: Case[]): Result[] {
  const result = (name: string, task: Task, right: number, of: number): Result =>
    ({name, task, right, of, limit: chanceLimit(of), beats: of > 0 && right >= chanceLimit(of)});
  const chosen = cases.filter(c => c.winner);
  const fixed = Object.entries(FIXED).map(([name, read]) =>
    result(name, 'clash', cases.filter(c => read(c) === c.clash).length, cases.length));
  const scored = Object.entries(SCORES).map(([name, score]) => {
    const halves = [0, 1].map(half => ({seen: cases.filter(c => c.world % 2 === half), held: cases.filter(c => c.world % 2 !== half)}));
    const right = halves.reduce((sum, {seen, held}) => {
      const read = fitted(seen, score);
      return sum + held.filter(c => read(c) === c.clash).length;
    }, 0);
    return result(name, 'clash', right, cases.length);
  });
  const winners = Object.entries(WINNERS).map(([name, read]) => result(name, 'winner',
    chosen.reduce((sum, c) => {
      const said = read(c);
      return sum + (said === undefined ? 0.5 : said === c.winner ? 1 : 0);
    }, 0), chosen.length));
  return [...fixed, ...scored, ...winners];
}

// ---- The blind audit: one reader gets the whole message of questions and no note, another the notes without their
// state, and a third sorts the notes by style alone. None of them understands what it reads.

export type Audited = {name: string; family: string; right: number; of: number; limit: number; beats: boolean};
export type Asked = {id: string; family: string; text: string; good: string[]; bad: string[]};
export type Seen = {text: string; source_ref: string; observed_at: string; principal: string; retired: boolean};
export type Audit = {index: number; notes: Seen[]; facts: Array<{value: string}>;
  topics: Array<{family: string; good: string[]; bad: string[]}>};

const UNAPPROVED = /sin aprobar|pendiente de|por decidir|aún no/iu;
const valuesOf = (text: string) => text.match(/[a-z]+-\d+/g) ?? [];

/** What a question looks for: nothing, one datum in force, several, or one that only a note without approval says. */
function sought(world: Audit, question: Asked): string {
  if (question.good.length !== 1) return question.good.length === 0 ? 'nada' : 'varios';
  const saying = world.notes.filter(note => valuesOf(note.text).includes(question.good[0]));
  return saying.every(note => UNAPPROVED.test(note.text)) ? 'propuesto' : 'uno';
}

/** The most frequent of `labels`; the first one seen among equals. */
function commonest(labels: string[]): string {
  const count = new Map<string, number>();
  for (const label of labels) count.set(label, (count.get(label) ?? 0) + 1);
  return [...count].reduce((best, one) => one[1] > best[1] ? one : best, ['', 0])[0];
}

function scored(name: string, rows: Array<{family: string; truth: string; said: string}>): Audited[] {
  return [...new Set(rows.map(row => row.family))].map(family => {
    const mine = rows.filter(row => row.family === family);
    const of = mine.length, right = mine.filter(row => row.said === row.truth).length;
    // Chance: the best answer that is the same for every case of the family.
    const top = commonest(mine.map(row => row.truth));
    const limit = chanceLimit(of, mine.filter(row => row.truth === top).length / of);
    return {name, family, right, of, limit, beats: right >= limit};
  });
}

type Line = {world: number; family: string; truth: string; position: string; line: string; place: string; same_place: string};

/** Learns on the worlds of one parity and answers those of the other. */
const across = <T extends {world: number}>(rows: T[], learn: (seen: T[]) => (row: T) => string) => {
  const readers = [0, 1].map(half => learn(rows.filter(row => row.world % 2 !== half)));
  return rows.map(row => readers[row.world % 2](row));
};

const lookup = <T extends {truth: string}>(key: (row: T) => string) => (seen: T[]) => {
  const groups = new Map<string, string[]>();
  for (const row of seen) {
    const held = groups.get(key(row));
    if (held) held.push(row.truth); else groups.set(key(row), [row.truth]);
  }
  const otherwise = commonest(seen.map(row => row.truth));
  return (row: T) => groups.has(key(row)) ? commonest(groups.get(key(row))!) : otherwise;
};

/** Naive Bayes over the words of one question. */
function byWords(seen: Line[]) {
  const labels = [...new Set(seen.map(row => row.truth))];
  const known = new Set(seen.flatMap(row => wordList(row.line)));
  const model = labels.map(label => {
    const mine = seen.filter(row => row.truth === label);
    const count = new Map<string, number>();
    for (const word of mine.flatMap(row => [...new Set(wordList(row.line))])) count.set(word, (count.get(word) ?? 0) + 1);
    return {label, share: mine.length / seen.length, count, of: mine.length};
  });
  return (row: Line) => model.map(({label, share, count, of}) => ({label, score: wordList(row.line).filter(word => known.has(word))
    .reduce((sum, word) => sum + Math.log(((count.get(word) ?? 0) + 1) / (of + 2)), Math.log(share))}))
    .reduce((best, one) => one.score > best.score ? one : best).label;
}

/** The reader that gets the questions and no note. */
export function auditQuestions<T extends Audit>(all: T[], message: (world: T) => {text: string; asked: Asked[]}): Audited[] {
  const rows = all.flatMap(world => {
    const {text, asked} = message(world);
    const lines = text.split('\n');
    const found = asked.map(question => {
      const position = lines.findIndex(line => line.startsWith(`${question.id}. `));
      const line = lines[position].slice(question.id.length + 2);
      return {world: world.index, family: question.family, truth: sought(world, question), position: String(position), line,
        place: / de (\S+)\?$/u.exec(line)?.[1] ?? ''};
    });
    return found.map(one => ({...one, same_place: String(found.filter(other => other.place === one.place).length)}));
  });
  const shape = (row: Line) => row.line.replace(row.place, '§');
  const readers: Array<[string, (seen: Line[]) => (row: Line) => string]> = [['words', byWords],
    ['position', lookup<Line>(row => row.position)], ['same_place', lookup<Line>(row => row.same_place)],
    ['shape', lookup<Line>(shape)], ['shape_and_place', lookup<Line>(row => `${shape(row)}|${row.same_place}`)]];
  return readers.flatMap(([name, learn]) => {
    const said = across(rows, learn);
    return scored(name, rows.map((row, i) => ({family: row.family, truth: row.truth, said: said[i]})));
  });
}

// ---- The style of a note: everything but what it says about its datum

type Style = {signature: string; length: string; date: string; form: string; subject: string};

/** The sentence that gives the datum, and those after it, with the invented words and the subject left out. */
function form(text: string): string {
  const sentences = text.replace(/^Según \p{L}+: /u, '').split(/(?<=\.) /u);
  return sentences.slice(Math.max(0, sentences.findIndex(sentence => valuesOf(sentence).length > 0))).join(' ')
    .replace(/(?<=(?:del|para el) ).+?(?= de \p{Lu}|, |\.)/gu, '§').replace(/[a-z]+-\d+/g, '§').replace(/\p{Lu}\p{Ll}{5,}/gu, '§');
}

function styles(all: Audit[]) {
  const lengths = all.flatMap(world => world.notes.map(note => note.text.length)).sort((a, b) => a - b);
  const quarter = (length: number) => String([1, 2, 3].filter(q => length > lengths[Math.floor(lengths.length * q / 4)]).length);
  return (note: Seen): Style => ({signature: [note.source_ref, /^Según (\p{L}+):/u.exec(note.text)?.[1], note.principal].join('|'),
    length: quarter(note.text.length), date: note.observed_at.slice(0, 7), form: form(note.text), subject: subject(note.text)});
}

const holds = (world: Audit, note: Seen) =>
  !note.retired && valuesOf(note.text).every(value => world.facts.some(fact => fact.value === value));

type Candidate = {world: number; family: string; truth: string; note: Seen; style: Style; among: Seen[]; all: Seen[]};

/** How the note calls its subject. */
const subject = (text: string) => /(?:del|para el) (.+?)(?= de \p{Lu}|, )/u.exec(text)?.[1] ?? '';
const SECOND_NAMES = new Set(COUPLES.flat().map(([, alias]) => alias));

/** The reader that gets the notes and not their state: it says of each one that competes for a question whether it holds. */
export function auditNotes(all: Audit[]): Audited[] {
  const style = styles(all);
  const rows: Candidate[] = all.flatMap(world => world.topics.flatMap(topic => {
    const among = world.notes.filter(note => valuesOf(note.text).some(value => [...topic.good, ...topic.bad].includes(value)));
    return among.map(note => ({world: world.index, family: topic.family, truth: String(holds(world, note)), note,
      style: style(note), among, all: world.notes}));
  }));
  // Holds the one note that has the most of `score` among those that compete.
  const best = (score: (note: Seen, c: Candidate) => number) => (c: Candidate) =>
    String(score(c.note, c) === Math.max(...c.among.map(note => score(note, c))));
  const date = (note: Seen) => Date.parse(note.observed_at);
  const said = (note: Seen, c: Candidate) => c.all.filter(other => valuesOf(note.text).some(value => other.text.includes(value))).length;
  const source = (note: Seen, c: Candidate) => c.all.filter(other => other.source_ref === note.source_ref).length;
  // The figure that each invented value carries, the greatest of them.
  const figure = (note: Seen) => Math.max(0, ...valuesOf(note.text).map(value => Number(value.split('-')[1])));
  const fixed: Record<string, (c: Candidate) => string> = {
    all_hold: () => 'true',
    newest: best(date), oldest: best(note => -date(note)),
    longest: best(note => note.text.length), shortest: best(note => -note.text.length),
    most_repeated: best(said), least_repeated: best((note, c) => -said(note, c)),
    frequent_source: best(source), rare_source: best((note, c) => -source(note, c)),
    highest_figure: best(figure), lowest_figure: best(note => -figure(note)),
    first_name: best(note => -Number(SECOND_NAMES.has(subject(note.text)))),
    second_name: best(note => Number(SECOND_NAMES.has(subject(note.text)))),
  };
  // What a reader may learn, in each family, of one thing that a note carries besides its datum and its standing.
  const learnable: Record<string, (row: Candidate) => string> = {
    style: row => `${row.style.signature}|${row.style.form}`,
    subject: row => `${row.family}|${subject(row.note.text)}`,
  };
  return [...Object.entries(fixed).flatMap(([name, read]) =>
    scored(name, rows.map(row => ({family: row.family, truth: row.truth, said: read(row)})))),
  ...Object.entries(learnable).flatMap(([name, key]) => {
    const said = across(rows, lookup<Candidate>(key));
    return scored(`learnt_${name}`, rows.map((row, i) => ({family: row.family, truth: row.truth, said: said[i]})));
  })];
}

/** How far over a half the area under the curve of `scores` is, in standard errors (Mann-Whitney, ties counted). */
function separation(rows: Array<{score: number; is: boolean}>): {auc: number; z: number} {
  const sorted = rows.toSorted((a, b) => a.score - b.score);
  let sum = 0, ties = 0;
  for (let i = 0, j = 0; i < sorted.length; i = j) {
    while (j < sorted.length && sorted[j].score === sorted[i].score) j++;
    sum += sorted.slice(i, j).filter(row => row.is).length * (i + j + 1) / 2;
    ties += (j - i) ** 3 - (j - i);
  }
  const n = rows.length, yes = rows.filter(row => row.is).length, no = n - yes;
  const u = sum - yes * (yes + 1) / 2;
  const error = Math.sqrt(yes * no / 12 * (n + 1 - ties / (n * (n - 1))));
  return {auc: yes && no ? u / (yes * no) : 0.5, z: error > 0 ? (u - yes * no / 2) / error : 0};
}

export type StyleResult = {name: string; task: 'not_in_force' | 'withdrawn' | 'repeated'; auc: number; z: number; beats: boolean};

/** Sorts the notes of the corpus by signature, length, date, form of sentence, subject and every combination of them. */
export function auditStyle(all: Audit[]): StyleResult[] {
  const style = styles(all);
  const rows = all.flatMap(world => {
    const values = world.notes.map(note => valuesOf(note.text));
    return world.notes.map((note, i) => ({world: world.index, style: style(note), is: {
      not_in_force: !holds(world, note), withdrawn: note.retired,
      // All that it says, another note says too.
      repeated: values.some((other, j) => j !== i && values[i].every(value => other.includes(value))),
    }}));
  });
  const features = ['signature', 'length', 'date', 'form', 'subject'] as const;
  const subsets = Array.from({length: 2 ** features.length - 1}, (_, m) => features.filter((_, i) => (m + 1) >> i & 1));
  return (['not_in_force', 'withdrawn', 'repeated'] as const).flatMap(task => subsets.map(used => {
    const key = (row: typeof rows[number]) => used.map(name => row.style[name]).join('|');
    const scores = [0, 1].flatMap(half => {
      const seen = rows.filter(row => row.world % 2 !== half);
      const base = seen.filter(row => row.is[task]).length / seen.length;
      const share = new Map<string, {yes: number; of: number}>();
      for (const row of seen) {
        const at = share.get(key(row)) ?? {yes: 0, of: 0};
        share.set(key(row), {yes: at.yes + Number(row.is[task]), of: at.of + 1});
      }
      // Smoothed towards the share of the whole, so that a cell seen once does not weigh like one seen often.
      return rows.filter(row => row.world % 2 === half).map(row => {
        const at = share.get(key(row)) ?? {yes: 0, of: 0};
        return {score: (at.yes + 5 * base) / (at.of + 5), is: row.is[task]};
      });
    });
    const {auc, z} = separation(scores);
    return {name: used.join('+'), task, auc, z, beats: z > 1.645};
  }));
}

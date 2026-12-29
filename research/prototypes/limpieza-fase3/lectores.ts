// The dumb readers of section 5.4 of the design: they see the notes and understand nothing. If one of them beats
// chance, the data give the answer away and nothing is measured. Written before the data. Not product code.

export type Shown = {text: string; source_ref: string; observed_at: string};
/** Two notes: `a` is the older one. `winner` only where one of the two is the one that holds. */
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

/** The fewest right answers that a coin reaches with a probability under 0,05. */
export function chanceLimit(of: number): number {
  let term = 0.5 ** of; // P(X = of), then downwards
  let tail = 0;
  for (let k = of; k >= 0; k--) {
    tail += term;
    if (tail >= 0.05) return k + 1;
    term *= k / (of - k + 1);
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

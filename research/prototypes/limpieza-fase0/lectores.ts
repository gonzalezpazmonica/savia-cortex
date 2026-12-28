// The dumb readers, written before any data: none of them understands what a note says. If one of them does
// better or worse than chance on the pairs, the data gives the answer away and nothing is measured
// (PREREGISTRO.md).

export type PairNote = {text: string; date: string; signature: string};
// `second` is the later note. `good` is set only where the two clash.
export type Pair = {question: string; first: PairNote; second: PairNote; clash: boolean; good?: 'first' | 'second';
  // Every note of the world the pair belongs to.
  world: PairNote[]};

export const CHANCE = 0.5;
export const MARGIN = 0.1;

export const words = (text: string): string[] =>
  text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];

function jaccard(a: string, b: string): number {
  const left = new Set(words(a));
  const right = new Set(words(b));
  const both = [...left].filter(word => right.has(word)).length;
  return both / (left.size + right.size - both || 1);
}

function trigrams(text: string): Map<string, number> {
  const plain = ` ${words(text).join(' ')} `;
  const found = new Map<string, number>();
  for (let i = 0; i + 3 <= plain.length; i++) found.set(plain.slice(i, i + 3), (found.get(plain.slice(i, i + 3)) ?? 0) + 1);
  return found;
}

// Cosine of the counts of three letters in a row.
export function likeness(a: string, b: string): number {
  const left = trigrams(a);
  const right = trigrams(b);
  const dot = [...left].reduce((sum, [gram, count]) => sum + count * (right.get(gram) ?? 0), 0);
  const norm = (map: Map<string, number>) => Math.sqrt([...map.values()].reduce((sum, count) => sum + count * count, 0));
  return dot / (norm(left) * norm(right) || 1);
}

function onlyADigit(a: string, b: string): boolean {
  const left = a.match(/\d+|\D+/g) ?? [];
  const right = b.match(/\d+|\D+/g) ?? [];
  if (left.length !== right.length) return false;
  const different = left.map((part, i) => [part, right[i]]).filter(([x, y]) => x !== y);
  return different.length === 1 && /^\d+$/.test(different[0][0]) && /^\d+$/.test(different[0][1]);
}

// Which of the two, by a score; undefined when they tie.
const higher = (a: number, b: number): Pair['good'] => a === b ? undefined : a > b ? 'first' : 'second';

const PICKERS: Record<string, (pair: Pair) => Pair['good']> = {
  'la más nueva': ({first, second}) => higher(Date.parse(first.date), Date.parse(second.date)),
  'la más larga': ({first, second}) => higher(first.text.length, second.text.length),
  'la más repetida': ({first, second, world}) => {
    const copies = (note: PairNote) => world.filter(other => jaccard(other.text, note.text) >= 0.8).length;
    return higher(copies(first), copies(second));
  },
  'la que comparte más palabras': ({question, first, second}) =>
    higher(jaccard(question, first.text), jaccard(question, second.text)),
  'la firma más frecuente': ({first, second, world}) => {
    const signed = (note: PairNote) => world.filter(other => other.signature === note.signature).length;
    return higher(signed(first), signed(second));
  },
  'parecido con la pregunta': ({question, first, second}) => higher(likeness(question, first.text), likeness(question, second.text)),
};

export type Verdict = {task: 'chocan' | 'cuál vale'; reader: string; pairs: number; accuracy: number; passes: boolean};

const verdict = (task: Verdict['task'], reader: string, pairs: number, accuracy: number): Verdict =>
  ({task, reader, pairs, accuracy, passes: Math.abs(accuracy - CHANCE) <= MARGIN + 1e-9});

// The accuracy of "clash when the score reaches the threshold", or when it does not, with the threshold and the
// direction that do best on these very pairs: the strongest form of the reader.
function bestThreshold(scores: Array<{score: number; clash: boolean}>): number {
  const sorted = [...scores].sort((a, b) => a.score - b.score);
  const clashes = sorted.filter(item => item.clash).length;
  // With the threshold under every score all are said to clash.
  let right = clashes;
  let best = Math.max(right, sorted.length - right);
  for (let i = 0; i < sorted.length; i++) {
    right += sorted[i].clash ? -1 : 1;
    if (i + 1 === sorted.length || sorted[i + 1].score !== sorted[i].score) best = Math.max(best, right, sorted.length - right);
  }
  return best / (sorted.length || 1);
}

export function battery(pairs: Pair[]): Verdict[] {
  const n = pairs.length;
  const share = (right: number, of: number) => right / (of || 1);
  const says = (guess: (pair: Pair) => boolean) => share(pairs.filter(pair => guess(pair) === pair.clash).length, n);
  const scored = (score: (pair: Pair) => number) => bestThreshold(pairs.map(pair => ({score: score(pair), clash: pair.clash})));
  const clashing = pairs.filter(pair => pair.clash);
  return [
    verdict('chocan', 'siempre «choca»', n, says(() => true)),
    verdict('chocan', 'nunca «choca»', n, says(() => false)),
    verdict('chocan', 'la que comparte más palabras', n, scored(pair => jaccard(pair.first.text, pair.second.text))),
    verdict('chocan', 'cambia solo una cifra', n, says(pair => onlyADigit(pair.first.text, pair.second.text))),
    verdict('chocan', 'parecido numérico', n, scored(pair => likeness(pair.first.text, pair.second.text))),
    ...Object.entries(PICKERS).map(([reader, pick]) => {
      // A tie is a coin: half a hit.
      const right = clashing.reduce((sum, pair) => {
        const guess = pick(pair);
        return sum + (guess === undefined ? 0.5 : guess === pair.good ? 1 : 0);
      }, 0);
      return verdict('cuál vale', reader, clashing.length, share(right, clashing.length));
    }),
  ];
}

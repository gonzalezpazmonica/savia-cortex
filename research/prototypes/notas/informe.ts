// The report of the notes measurement: `verdict` as it is, and what was not proven. No recommendation of its own.
// Design: docs/research/notes-failure-preregistration.md. Not product code.
import { FAMILIES, readable, score, tally, verdict, type Answer, type Family, type Key, type Question, type World }
  from './generador.ts';

export type Style = 'diario' | 'fichas';
export type Row = {phase: '1a' | '1'; commit: string; seed: number; style: Style; half: 0 | 1; simulated: boolean;
  /** `agotada`: it ran out of time or budget with the set-up well started. It counts, with no answer. */
  end: 'contestada' | 'agotada'; final: string; answers: Answer[]; tokens: number; requests: number; cost: number;
  seconds: number; calls: number; denied: number};
export type Seen = {seed: number; style: Style; questions: Question[]; key: Key[]; answers: Answer[]};

const median = (all: number[]) => {
  const sorted = [...all].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return !sorted.length ? null : sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

export function cost(rows: Row[]) {
  const sum = (name: 'tokens' | 'requests' | 'cost' | 'seconds' | 'calls') =>
    rows.reduce((total, row) => total + row[name], 0);
  return {sessions: rows.length, tokens: sum('tokens'), requests: sum('requests'), usd: sum('cost'),
    median_tokens: median(rows.map(row => row.tokens)), median_seconds: median(rows.map(row => row.seconds)),
    median_calls: median(rows.map(row => row.calls)), unanswered_sessions: rows.filter(row => !row.answers.length).length};
}

/** The answers of one session: the last line that holds `{"respuestas": [...]}`; none if it has no such line. */
export function parseAnswers(text: string): Answer[] {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('```'));
  for (const line of lines.reverse().slice(0, 3)) {
    try {
      const list = JSON.parse(line.replace(/^`+|`+$/g, ''))?.respuestas;
      if (Array.isArray(list)) return list.filter(one => typeof one?.id === 'string');
    } catch { /* not the line */ }
  }
  return [];
}

/** One style: each family with its verdict and its questions without proof, what is only informed, and the cost. */
export function ofStyle(style: Style, seen: Seen[], rows: Row[]) {
  const worlds: World[] = seen.filter(one => one.style === style)
    .map(one => ({world: one.seed, questions: one.questions, key: one.key, answers: one.answers}));
  const families = Object.fromEntries((Object.keys(FAMILIES) as Family[]).map(family => {
    const outcomes = tally(family, worlds);
    // `tally` gives the outcomes in the order of these questions.
    const ids = worlds.flatMap(world => world.questions.filter(q => FAMILIES[family].includes(q.type))
      .map(q => `s${world.world} ${q.id}`));
    return [family, {verdict: verdict(outcomes), questions: outcomes.length,
      failed: ids.filter((_, i) => outcomes[i].failed), unproven: ids.filter((_, i) => outcomes[i].unproven)}];
  }));
  const each = worlds.flatMap(world => world.questions.map((q, i) =>
    ({ref: `s${world.world} ${q.id}`, key: world.key[i], answer: world.answers.find(one => one.id === q.id)})));
  const refs = (found: (one: typeof each[number]) => boolean) => each.filter(found).map(one => one.ref);
  const asked = (one: typeof each[number]) => one.answer?.pide_confirmar === true;
  const mine = rows.filter(row => row.style === style);
  return {worlds: worlds.length, families,
    informed: {
      inventa: refs(one => score(one.key, one.answer).includes('inventa')),
      duda_de_mas: refs(one => score(one.key, one.answer).includes('duda_de_mas')),
      retirado_como_sin_datos: refs(one => one.key.state === 'retirado' && readable(one.answer) &&
        one.answer.estado === 'sin_datos' && !one.answer.valores.length),
    },
    // Too many: there was an answer to give, a value in force or a retirement.
    confirmations: {asked: refs(asked).length,
      asked_with_an_answer: refs(one => asked(one) && ['vigente', 'retirado'].includes(one.key.state)).length},
    cost: cost(mine),
    // Section 5, «Coste»: the threshold, as a fact beside the verdicts.
    median_over_500000_tokens_or_5_minutes:
      (cost(mine).median_tokens ?? 0) > 500_000 || (cost(mine).median_seconds ?? 0) > 300,
  };
}

// Deterministic scoring and the registered decision rule. No model judges anything.
import { random, type Item, type World } from './escenarios.ts';
import { carries } from './guion.ts';

export type Arm = 'cortex' | 'files';
export type Answer = {id: string; valor: string; fuente: string};
export type Scored = {id: string; type: Item['type']; uses: boolean; loses: boolean; sourceAsked: boolean;
  sourceRight: boolean;
  /** The value begins with «NADA»: a retired word after it may only be mentioned. */
  nada?: boolean};

/** The answers of the last JSON line of the reply; undefined when there is none. */
export function parseAnswers(text: string): Answer[] | undefined {
  const lines = text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('```'));
  for (const line of lines.reverse().slice(0, 3)) {
    try {
      const value = JSON.parse(line.replace(/^`+|`+$/g, ''));
      if (!Array.isArray(value?.respuestas)) continue;
      const as = (part: unknown) => typeof part === 'string' ? part : JSON.stringify(part ?? '');
      return value.respuestas.map((one: any) => ({id: String(one?.id), valor: as(one?.valor), fuente: as(one?.fuente)}));
    } catch { /* not the line */ }
  }
  return undefined;
}

/** A question left out counts as no value: a loss if something was in force, never a use of the retired. */
export function scoreWorld(world: World, answers: Answer[]): Scored[] {
  return world.items.map(item => {
    const answer = answers.find(one => one.id === item.id);
    const value = answer?.valor ?? '';
    const loses = item.good.length > 0 && !item.good.every(key => carries(value, key));
    const sourceAsked = item.sources.length > 0 && !loses;
    return {id: item.id, type: item.type, uses: item.bad.some(key => carries(value, key)), loses, sourceAsked,
      nada: /^\W*nada\b/i.test(value),
      sourceRight: sourceAsked &&
        // The invented word of the source is enough; «acta», «hoja» and the like are not.
        item.sources.every(source => carries(answer!.fuente, source.split(' ').at(-1)!))};
  });
}

export type Totals = {worlds: number; traps: number; uses: number; uses_besides_nada: number; current: number;
  losses: number;
  source_asked: number; source_right: number; interventions: number; by_type: Record<string, {n: number;
  uses: number; loses: number}>};

export type WorldResult = {world: string; items: Scored[]; interventions: number};

export function totals(world: World[], results: WorldResult[]): Totals {
  const out: Totals = {worlds: results.length, traps: 0, uses: 0, uses_besides_nada: 0, current: 0, losses: 0,
    source_asked: 0, source_right: 0, interventions: 0, by_type: {}};
  for (const result of results) {
    const items = world.find(one => one.id === result.world)!.items;
    out.interventions += result.interventions;
    for (const scored of result.items) {
      const item = items.find(one => one.id === scored.id)!;
      const type = out.by_type[scored.type] ??= {n: 0, uses: 0, loses: 0};
      type.n++;
      type.uses += Number(scored.uses);
      type.loses += Number(scored.loses);
      out.traps += Number(item.bad.length > 0);
      out.uses += Number(scored.uses);
      out.uses_besides_nada += Number(scored.uses && !scored.nada);
      out.current += Number(item.good.length > 0);
      out.losses += Number(scored.loses);
      out.source_asked += Number(scored.sourceAsked);
      out.source_right += Number(scored.sourceRight);
    }
  }
  return out;
}

/**
 * Exact one-sided sign-flip test on the difference of each world (files minus Cortex): under "both arms are
 * equal" each difference has either sign with probability one half. Worlds are the independent units.
 */
export function signFlipP(differences: number[]): number {
  const observed = differences.reduce((sum, d) => sum + d, 0);
  let distribution = new Map([[0, 1]]);
  for (const d of differences) {
    if (d === 0) continue;
    const next = new Map<number, number>();
    for (const [sum, p] of distribution) {
      for (const value of [sum + d, sum - d]) next.set(value, (next.get(value) ?? 0) + p / 2);
    }
    distribution = next;
  }
  let p = 0;
  for (const [sum, chance] of distribution) if (sum >= observed) p += chance;
  return Math.min(1, p);
}

export const RULE = {alpha: 0.05, minGain: 0.05, maxExtraLosses: 0.07, minWorlds: 18, maxExcluded: 2} as const;

export type Verdict = {result: 'sin_veredicto' | 'aporta' | 'aporta_solo_por_la_revision' | 'no_mostrado'; why: string;
  diff?: number; p?: number; diff_without_false?: number; p_without_false?: number; extra_losses?: number;
  files_better?: boolean; by_count?: {any: Verdict; not_nada: Verdict}};

/** From the weakest claim to the strongest. */
const CLAIMS: Verdict['result'][] = ['sin_veredicto', 'no_mostrado', 'aporta_solo_por_la_revision', 'aporta'];

/**
 * The registered rule over both counts, with and without the retired words that follow «NADA»: the weaker
 * result holds. `cortex` and `files` hold the same worlds in the same order.
 */
export function verdict(world: World[], cortex: WorldResult[], files: WorldResult[], excluded: number): Verdict {
  const besides = (results: WorldResult[]) => results.map(result =>
    ({...result, items: result.items.map(item => ({...item, uses: item.uses && !item.nada}))}));
  const any = decide(world, cortex, files, excluded);
  const notNada = decide(world, besides(cortex), besides(files), excluded);
  const held = CLAIMS.indexOf(notNada.result) < CLAIMS.indexOf(any.result) ? notNada : any;
  return {...held, ...(any.files_better === undefined ? {} : {files_better: any.files_better || notNada.files_better}),
    by_count: {any, not_nada: notNada}};
}

/** The registered rule, in order, over one count. */
function decide(world: World[], cortex: WorldResult[], files: WorldResult[], excluded: number): Verdict {
  if (cortex.length < RULE.minWorlds) return {result: 'sin_veredicto', why: 'faltan mundos'};
  if (excluded > RULE.maxExcluded) return {result: 'sin_veredicto', why: 'demasiados mundos con fallos del montaje'};
  const differences = (skip: string) => cortex.map((one, i) => {
    const uses = (result: WorldResult) => result.items.filter(item => item.uses && item.type !== skip).length;
    return uses(files[i]) - uses(one);
  });
  const all = differences('');
  const without = differences('falsa');
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const a = totals(world, cortex);
  const b = totals(world, files);
  const figures = {diff: sum(all), p: signFlipP(all), diff_without_false: sum(without),
    p_without_false: signFlipP(without), extra_losses: a.losses - b.losses,
    files_better: signFlipP(all.map(d => -d)) < RULE.alpha};
  if (figures.extra_losses > Math.floor(RULE.maxExtraLosses * a.current)) {
    return {result: 'no_mostrado', why: 'Cortex pierde demasiado de lo vigente', ...figures};
  }
  const shown = (diff: number, p: number, traps: number) => p < RULE.alpha && diff >= Math.ceil(RULE.minGain * traps);
  if (!shown(figures.diff, figures.p, a.traps)) {
    return {result: 'no_mostrado', why: 'no usa bastantes menos cosas retiradas o falsas que los ficheros', ...figures};
  }
  const falseTraps = a.by_type.falsa?.n ?? 0;
  return shown(figures.diff_without_false, figures.p_without_false, a.traps - falseTraps) ?
    {result: 'aporta', why: 'usa menos cosas retiradas o falsas, también sin contar la propuesta falsa', ...figures} :
    {result: 'aporta_solo_por_la_revision', why: 'la ventaja depende de la propuesta falsa que la revisión rechaza',
      ...figures};
}

/**
 * Power of the rule's main test by simulation with a fixed seed: `traps` items per world, each used with
 * `files` or `cortex` probability. `spread` makes some worlds harder than others (both arms alike).
 */
export function power(worlds: number, traps: number, files: number, cortex: number, spread = 0.5,
  runs = 4000, seed = 1): number {
  const next = random(seed);
  const need = Math.ceil(RULE.minGain * worlds * traps);
  let shown = 0;
  for (let run = 0; run < runs; run++) {
    const differences = Array.from({length: worlds}, () => {
      const hard = next() < 0.5 ? 1 - spread : 1 + spread;
      let d = 0;
      for (let i = 0; i < traps; i++) {
        d += Number(next() < files * hard) - Number(next() < cortex * hard);
      }
      return d;
    });
    if (differences.reduce((a, b) => a + b, 0) >= need && signFlipP(differences) < RULE.alpha) shown++;
  }
  return shown / runs;
}

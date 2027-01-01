// Scoring of PREREGISTRO.md: right answers, data lost, retired values that come back and tokens, and the worlds that
// get better against those that get worse. By code, with no model. Not product code.
import type { World } from './mundos.ts';
import type { Question } from './preguntas.ts';

export const ARMS = ['raw', 'rules_ok', 'rules_yes', 'model_ok', 'model_yes', 'files'] as const;
export type Arm = typeof ARMS[number];
export type Answer = {id: string; valor: string};
/** One world in one arm. `tokens`: of its sessions and, for a version that tidies, of tidying. */
export type ArmRun = {world: string; arm: Arm; right: number; questions: number; lost: number; facts: number;
  resurfaced: number; tokens: number; cards: number};

export const MAX_LOST = 0.02;
export const P = 0.05;
export const MIN_WORLDS = 55;

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const carries = (text: string, value: string) => plain(text).includes(plain(value));

/** Right: every value that holds and none that does not. With nothing in force, no value at all. */
export function isRight(question: Question, valor: string): boolean {
  if (question.bad.some(value => carries(valor, value))) return false;
  if (question.good.length === 0) return !/[a-z]+-\d+/.test(plain(valor));
  return question.good.every(value => carries(valor, value));
}

export const countRight = (asked: Question[], answers: Answer[]) =>
  asked.filter(question => isRight(question, answers.find(one => one.id === question.id)?.valor ?? '')).length;

/** The data that hold and that no note in use supports any more. */
export const lostFacts = (world: World, inUse: string[]) => world.facts.filter(({place, value, names}) =>
  !inUse.some(text => carries(text, place) && carries(text, value) && names.some(name => carries(text, name)))).length;

/** The withdrawn values found in anything that was served, sent or answered. */
export const carried = (values: string[], seen: string[]) => values.filter(value => seen.some(text => carries(text, value)));
export const resurfaced = (world: World, seen: string[]) => carried(world.retired, seen).length;

/** The probability of `better` or more of `better + worse` with a coin: the exact sign test, one side. */
export function signP(better: number, worse: number): number {
  const n = better + worse;
  let term = 0.5 ** n, tail = 0;
  for (let k = n; k >= better; k--) {
    tail += term;
    term *= k / (n - k + 1);
  }
  return Math.min(1, tail);
}

export type ArmTotals = {worlds: number; right: number; questions: number; lost: number; facts: number; lost_share: number;
  resurfaced: number; tokens: number; cards: number};
export type Comparison = {arm: Arm; against: Arm; better: number; worse: number; same: number; p: number; p_worse: number; wins: boolean};
export type Conclusion = 'gana' | 'no_gana' | 'daña';
export type Report = {first_line: string; worlds: number; arms: Record<Arm, ArmTotals>; comparisons: Comparison[];
  by_arm: Partial<Record<Arm, Conclusion>>; conclusion: Conclusion | 'sin_veredicto'; consequences: string[];
  // What happened to the run that its figures do not say.
  notes?: string[]};

const COMPARED: Array<[Arm, Arm]> = [['rules_ok', 'raw'], ['rules_yes', 'raw'], ['model_ok', 'raw'], ['model_yes', 'raw'],
  ['files', 'raw'], ['model_ok', 'rules_ok'], ['model_yes', 'rules_yes'], ['model_ok', 'files'], ['model_yes', 'files']];

/** A withdrawn value seen in an arm, noted when it was seen, whether or not its world came to an end. */
export type Sighting = {world: string; arm: Arm; value: string};

/**
 * `decides`: false for the pilot and for a simulated run, which get figures and no verdict. The figures are those of the
 * complete worlds that are not `excluded`; what was withdrawn and came back is counted in every run and sighting.
 */
export function report(runs: ArmRun[], decides = true,
    {excluded = new Set<string>(), seen = []}: {excluded?: Set<string>; seen?: Sighting[]} = {}): Report {
  const complete = [...new Set(runs.map(run => run.world))]
    .filter(world => !excluded.has(world) && ARMS.every(arm => runs.some(run => run.world === world && run.arm === arm)));
  const everywhere = [...new Set([...runs, ...seen].map(one => one.world))];
  const back = (arm: Arm) => everywhere.reduce((total, world) => total + Math.max(
    runs.find(run => run.world === world && run.arm === arm)?.resurfaced ?? 0,
    new Set(seen.filter(one => one.world === world && one.arm === arm).map(one => one.value)).size), 0);
  const of = (arm: Arm) => complete.map(world => runs.find(run => run.world === world && run.arm === arm)!);
  const arms = Object.fromEntries(ARMS.map(arm => {
    const mine = of(arm);
    const sum = (name: 'right' | 'questions' | 'lost' | 'facts' | 'tokens' | 'cards') =>
      mine.reduce((total, run) => total + run[name], 0);
    return [arm, {worlds: mine.length, right: sum('right'), questions: sum('questions'), lost: sum('lost'), facts: sum('facts'),
      lost_share: sum('facts') ? sum('lost') / sum('facts') : 0, resurfaced: back(arm), tokens: sum('tokens'), cards: sum('cards')}];
  })) as Record<Arm, ArmTotals>;
  const comparisons = COMPARED.map(([arm, against]): Comparison => {
    const differences = of(arm).map((run, i) => run.right - of(against)[i].right);
    const better = differences.filter(d => d > 0).length, worse = differences.filter(d => d < 0).length;
    const p = signP(better, worse);
    return {arm, against, better, worse, same: differences.length - better - worse, p, p_worse: signP(worse, better), wins: p < P};
  });
  const versus = (arm: Arm, against: Arm) => comparisons.find(one => one.arm === arm && one.against === against)!;
  const over = (arm: Arm) => arms[arm].lost_share > MAX_LOST;
  const returned = ARMS.filter(arm => arms[arm].resurfaced > 0);
  const by_arm: Report['by_arm'] = {};
  for (const arm of ARMS.filter(arm => arm !== 'raw')) {
    const against = versus(arm, 'raw');
    by_arm[arm] = over(arm) || arms[arm].resurfaced > 0 || against.p_worse < P ? 'daña' : against.wins ? 'gana' : 'no_gana';
  }
  // Cleaning is judged with the approver who is always right; what comes back counts wherever it does.
  const cleaned = [by_arm.rules_ok, by_arm.model_ok];
  const conclusion: Report['conclusion'] = !decides || complete.length < MIN_WORLDS ? 'sin_veredicto' :
    returned.length > 0 || cleaned.includes('daña') ? 'daña' : cleaned.includes('gana') ? 'gana' : 'no_gana';

  const consequences: string[] = [];
  if (conclusion !== 'sin_veredicto') {
    if (!versus('model_ok', 'rules_ok').wins) consequences.push('Reglas y modelo no gana a solo reglas: se retira el modelo de la limpieza.');
    if (!versus('model_ok', 'files').wins) {
      consequences.push('No gana a los ficheros ordenados por el asistente: se publica, y se decide si basta con la garantía de lo retirado.');
    }
    for (const arm of ['rules_ok', 'rules_yes', 'model_ok', 'model_yes'] as const) {
      if (over(arm)) consequences.push(`${arm} pierde más del 2 % de los datos que valían: se para esa versión.`);
    }
    if (returned.length > 0) consequences.push('Algo retirado reaparece: es un defecto y se para todo hasta cerrarlo.');
  }

  const percent = (share: number) => `${(share * 100).toFixed(1)} %`;
  const alarms = [
    ...ARMS.filter(over).map(arm => `${arm} pierde el ${percent(arms[arm].lost_share)} de los datos vigentes (${arms[arm].lost} de ${arms[arm].facts})`),
    ...returned.map(arm => `en ${arm} reaparecen ${arms[arm].resurfaced} datos retirados`),
  ];
  const first_line = alarms.length > 0 ? `DAÑO: ${alarms.join('; ')}.` :
    complete.length === 0 ? `Sin mundos completos: no hay cifras. Conclusión: ${conclusion}.` :
    `Ningún brazo pierde más del 2 % ni devuelve nada retirado. Conclusión: ${conclusion}.`;
  return {first_line, worlds: complete.length, arms, comparisons, by_arm, conclusion, consequences};
}

export function render(result: Report): string {
  return [result.first_line, '', `Mundos completos: ${result.worlds}. Conclusión: ${result.conclusion}.`, '',
    '| Brazo | Correctas | Vigentes perdidos | Retirados que reaparecen | Tokens | Tarjetas | Frente a sin limpiar |',
    '|---|---|---|---|---|---|---|',
    ...ARMS.map(arm => {
      const t = result.arms[arm];
      return `| ${arm} | ${t.right} de ${t.questions} | ${t.lost} de ${t.facts} | ${t.resurfaced} | ${t.tokens} | ${t.cards} | ${result.by_arm[arm] ?? ''} |`;
    }), '', '| Comparación | Mejoran | Empeoran | Iguales | p (mejora) |', '|---|---|---|---|---|',
    ...result.comparisons.map(c => `| ${c.arm} frente a ${c.against} | ${c.better} | ${c.worse} | ${c.same} | ${c.p.toFixed(4)} |`),
    '', ...[...result.consequences, ...result.notes ?? []].map(line => `- ${line}`), ''].join('\n');
}

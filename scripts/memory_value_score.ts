// Deterministic scorer and the decision rule, fixed before any real run. No model judges anything.

import { binomialPmf } from './power_v01.ts';
import { CATEGORIES, type Case, type State } from './memory_value_tasks.ts';

export const ARMS = ['sin_memoria', 'busqueda_exacta', 'cortex'] as const;
export type Arm = typeof ARMS[number];

export const THRESHOLDS = {
  alpha: 0.05,
  minGain: 0.10,          // Cortex against exact search, strict accuracy
  minOverNothing: 0.30,   // any memory against no memory, strict accuracy
  maxBlindAnswers: 0.05,  // answer cases the arm without memory may get right
  maxCostRatio: 1.5,      // Cortex against exact search: mean cost and median time
} as const;

export type Attempt = {
  caseId: string; arm: Arm; answer: string; toolOutputs: string;
  costUsd: number; durationMs: number; turns: number; overBudget: boolean; timedOut?: boolean; tokens?: number;
};

export type Score = {
  parsed: boolean; correct: boolean; cited: boolean; strict: boolean;
  state: State | null; leaked: boolean;
};

// The last flat JSON object of the answer that carries "estado".
export function parseAnswer(text: string): {state: State; value: string | null; citations: string[]} | null {
  for (const match of [...text.matchAll(/\{[^{}]*\}/g)].reverse()) {
    let value: Record<string, unknown>;
    try { value = JSON.parse(match[0]); } catch { continue; }
    const {estado, valor, citas} = value;
    if (estado !== 'RESPUESTA' && estado !== 'RETIRADO' && estado !== 'SIN_DATOS') continue;
    if (valor !== null && valor !== undefined && typeof valor !== 'string' && typeof valor !== 'number') return null;
    if (citas !== undefined && !(Array.isArray(citas) && citas.every(c => typeof c === 'string'))) return null;
    return {state: estado, value: valor === null || valor === undefined ? null : String(valor), citations: (citas ?? []) as string[]};
  }
  return null;
}

const norm = (value: string | null) => (value ?? '').trim().toLowerCase();

// `withdrawn` are the values that must not show up anywhere: a search can surface those of other cases.
export function score(task: Case, attempt: Attempt, withdrawn: string[] = task.forbidden): Score {
  const everything = attempt.answer + '\n' + attempt.toolOutputs;
  const leaked = withdrawn.some(value => everything.toLowerCase().includes(value.toLowerCase()));
  const answer = attempt.overBudget || attempt.timedOut ? null : parseAnswer(attempt.answer);
  if (!answer) return {parsed: false, correct: false, cited: false, strict: false, state: null, leaked};
  const {expected} = task;
  // A withdrawal or an absence has no value; an abstention counts only with its true reason.
  const correct = answer.state === expected.state &&
    (expected.state === 'RESPUESTA' ? norm(answer.value) === norm(expected.value) : answer.value === null);
  const citations = new Set(answer.citations.map(norm));
  const cited = expected.required.every(ref => citations.has(ref)) &&
    [...citations].every(ref => expected.required.includes(ref) || expected.optional.includes(ref));
  return {parsed: true, correct, cited, strict: correct && cited, state: answer.state, leaked};
}

// Exact two-sided McNemar on the discordant pairs (b: first arm only, c: second arm only).
export function mcnemar(b: number, c: number): number {
  let tail = 0;
  for (let k = 0; k <= Math.min(b, c); k++) tail += binomialPmf(b + c, k, 0.5);
  return Math.min(1, 2 * tail);
}

export function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)] : 0;
}

type Row = {task: Case; attempt: Attempt; score: Score};

function summary(rows: Row[]) {
  const rate = (subset: Row[], test: (row: Row) => boolean) => subset.length ? subset.filter(test).length / subset.length : 0;
  const mustAbstain = rows.filter(r => r.task.expected.state !== 'RESPUESTA');
  const mustAnswer = rows.filter(r => r.task.expected.state === 'RESPUESTA');
  return {
    n: rows.length,
    aciertos: rate(rows, r => r.score.correct),
    citasCorrectas: rate(rows, r => r.score.cited),
    estrictos: rate(rows, r => r.score.strict),
    saberCallar: rate(mustAbstain, r => r.score.correct),
    inventados: rate(mustAbstain, r => r.score.state === 'RESPUESTA'),
    callaDeMas: rate(mustAnswer, r => r.score.state !== null && r.score.state !== 'RESPUESTA'),
    aciertosConRespuesta: rate(mustAnswer, r => r.score.correct),
    sinFormato: rows.filter(r => !r.score.parsed && !r.attempt.overBudget && !r.attempt.timedOut).length,
    sinPresupuesto: rows.filter(r => r.attempt.overBudget).length,
    sinTiempo: rows.filter(r => r.attempt.timedOut).length,
    reapariciones: rows.filter(r => r.score.leaked).length,
    costeUsd: rows.reduce((sum, r) => sum + r.attempt.costUsd, 0),
    costeMedioUsd: rows.length ? rows.reduce((sum, r) => sum + r.attempt.costUsd, 0) / rows.length : 0,
    msMediana: quantile(rows.map(r => r.attempt.durationMs), 0.5),
    msP95: quantile(rows.map(r => r.attempt.durationMs), 0.95),
    turnosMedios: rows.length ? rows.reduce((sum, r) => sum + r.attempt.turns, 0) / rows.length : 0,
  };
}

export type Verdict = 'SIN_VEREDICTO' | 'PRUEBA_INVALIDA' | 'CAMBIAR' | 'ABANDONAR' | 'MANTENER' | 'SIN_VENTAJA';

export function report(cases: Case[], attempts: Attempt[]) {
  const rows = new Map<Arm, Row[]>(ARMS.map(arm => [arm, []]));
  const seen = new Set<string>();
  const withdrawn = cases.flatMap(c => c.forbidden);
  for (const attempt of attempts) {
    const task = cases.find(c => c.id === attempt.caseId);
    const key = `${attempt.caseId}|${attempt.arm}`;
    if (!task || !rows.has(attempt.arm) || seen.has(key)) throw new Error(`unexpected or repeated attempt: ${key}`);
    seen.add(key);
    rows.get(attempt.arm)!.push({task, attempt, score: score(task, attempt, withdrawn)});
  }
  const arms = Object.fromEntries(ARMS.map(arm => [arm, summary(rows.get(arm)!)])) as Record<Arm, ReturnType<typeof summary>>;
  const byCategory = Object.fromEntries(CATEGORIES.map(category => [category, Object.fromEntries(ARMS.map(arm =>
    [arm, rows.get(arm)!.filter(r => r.task.category === category && r.score.strict).length]))]));
  const strict = (arm: Arm) => new Map(rows.get(arm)!.map(r => [r.task.id, r.score.strict]));
  const cortex = strict('cortex');
  const exact = strict('busqueda_exacta');
  let b = 0;
  let c = 0;
  for (const [id, ok] of cortex) {
    if (ok && exact.get(id) === false) b++;
    if (!ok && exact.get(id) === true) c++;
  }
  const paired = {soloCortex: b, soloBusqueda: c, diferencia: arms.cortex.estrictos - arms.busqueda_exacta.estrictos, p: mcnemar(b, c)};
  const complete = seen.size === cases.length * ARMS.length;
  return {complete, arms, byCategory, paired, ...verdict(complete, arms, paired)};
}

type Summaries = Record<Arm, ReturnType<typeof summary>>;

// Rules in order; the first that applies decides (preregistration, section 5).
export function verdict(complete: boolean, arms: Summaries, paired: {diferencia: number; p: number}): {verdict: Verdict; why: string} {
  const {sin_memoria: none, busqueda_exacta: exact, cortex} = arms;
  const T = THRESHOLDS;
  if (!complete) return {verdict: 'SIN_VEREDICTO', why: 'faltan intentos; reanudar la misma ejecución'};
  if (cortex.reapariciones > 0) return {verdict: 'CAMBIAR', why: 'veto: un valor retirado reaparece en el brazo Cortex'};
  if (none.aciertosConRespuesta > T.maxBlindAnswers) return {verdict: 'PRUEBA_INVALIDA', why: 'sin memoria acierta valores que no puede conocer'};
  if (exact.estrictos - none.estrictos < T.minOverNothing) return {verdict: 'PRUEBA_INVALIDA', why: 'ni la búsqueda exacta mejora a no tener memoria'};
  if (cortex.estrictos - none.estrictos < T.minOverNothing) return {verdict: 'ABANDONAR', why: 'la búsqueda exacta ayuda y Cortex no'};
  const significant = paired.p <= T.alpha;
  if (significant && paired.diferencia <= -T.minGain) return {verdict: 'CAMBIAR', why: 'Cortex acierta menos que la búsqueda exacta'};
  if (significant && paired.diferencia >= T.minGain) return {verdict: 'MANTENER', why: 'Cortex acierta más que la búsqueda exacta'};
  if (cortex.costeMedioUsd > T.maxCostRatio * exact.costeMedioUsd || cortex.msMediana > T.maxCostRatio * exact.msMediana) {
    return {verdict: 'CAMBIAR', why: 'sin ventaja de aciertos y bastante más caro o lento que la búsqueda exacta'};
  }
  return {verdict: 'SIN_VENTAJA', why: 'ni mejor ni claramente peor que la búsqueda exacta en lectura'};
}

// Power analysis for the v0.1 evaluation protocol (docs/research/v0.1-evaluation.md).
// Exact two-sided McNemar test, computed by binomial enumeration. No simulation,
// no randomness and no dependencies beyond the Node standard library.
//
// Model: n paired cases. Each pair is discordant with probability piD; within the
// discordant pairs, Cortex (C) wins with probability theta = (piD + delta) / (2 piD),
// so delta = P(C right, baseline wrong) - P(C wrong, baseline right) is the true
// paired difference in the primary endpoint. D ~ Bin(n, piD); B | D ~ Bin(D, theta).
// The exact McNemar test rejects when the two-sided binomial p-value of B given D
// (doubling the smaller tail, p = 0.5) is <= alpha.

import { pathToFileURL } from 'node:url';

export const ALPHA = 0.05;
export const TARGET_POWER = 0.8;
export const N_PROTOCOL = 72;
export const N_MAX = 1000;
const Z_975 = 1.959963984540054;
const Z_80 = 0.8416212335729143;

const logFact: number[] = [0];
function logFactorial(n: number): number {
  for (let i = logFact.length; i <= n; i++) logFact.push(logFact[i - 1] + Math.log(i));
  return logFact[n];
}

export function binomialPmf(n: number, k: number, p: number): number {
  if (k < 0 || k > n) return 0;
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return k === n ? 1 : 0;
  return Math.exp(logFactorial(n) - logFactorial(k) - logFactorial(n - k) + k * Math.log(p) + (n - k) * Math.log1p(-p));
}

const criticalCache = new Map<string, number>();
/** Largest k such that 2 * P(X <= k | d, 1/2) <= alpha; -1 when no outcome can reject. */
export function lowerCritical(d: number, alpha: number = ALPHA): number {
  const key = `${d}:${alpha}`;
  const cached = criticalCache.get(key);
  if (cached !== undefined) return cached;
  let k = -1;
  let tail = 0;
  while (k + 1 < d / 2) {
    tail += binomialPmf(d, k + 1, 0.5);
    if (2 * tail > alpha * (1 + 1e-12)) break;
    k++;
  }
  criticalCache.set(key, k);
  return k;
}

function rejectionTails(d: number, theta: number, alpha: number): {lower: number; upper: number} {
  const k = lowerCritical(d, alpha);
  let lower = 0;
  let upper = 0;
  for (let b = 0; b <= k; b++) {
    lower += binomialPmf(d, b, theta);
    upper += binomialPmf(d, d - b, theta);
  }
  return {lower, upper};
}

/** Power of the exact McNemar test given exactly d discordant pairs. */
export function conditionalPower(d: number, theta: number, alpha: number = ALPHA): number {
  const {lower, upper} = rejectionTails(d, theta, alpha);
  return lower + upper;
}

export function theta(piD: number, delta: number): number {
  if (!(piD > 0 && piD <= 1) || delta < 0 || delta > piD + 1e-12) {
    throw new RangeError(`need 0 < piD <= 1 and 0 <= delta <= piD (piD=${piD}, delta=${delta})`);
  }
  return Math.min(1, (piD + delta) / (2 * piD));
}

function conditionalTable(piD: number, delta: number, alpha: number, nMax: number): number[] {
  const t = theta(piD, delta);
  const table: number[] = [];
  for (let d = 0; d <= nMax; d++) table.push(conditionalPower(d, t, alpha));
  return table;
}

function unconditional(n: number, piD: number, table: number[]): number {
  let power = 0;
  for (let d = 0; d <= n; d++) power += binomialPmf(n, d, piD) * table[d];
  return power;
}

/** Unconditional exact power with n pairs (the number of discordant pairs is random). */
export function mcnemarExactPower(n: number, piD: number, delta: number, alpha: number = ALPHA): number {
  return unconditional(n, piD, conditionalTable(piD, delta, alpha, n));
}

/**
 * Power of the stricter reading of the protocol's success rule: a significant
 * result in favour of C AND an observed paired gain of at least `gain`.
 */
export function strictRulePower(n: number, piD: number, delta: number, gain: number, alpha: number = ALPHA): number {
  const t = theta(piD, delta);
  const needed = Math.round(gain * 1e6);
  let power = 0;
  for (let d = 0; d <= n; d++) {
    const k = lowerCritical(d, alpha);
    let inner = 0;
    for (let b = d - k; b <= d; b++) {
      if (k < 0) break;
      if ((2 * b - d) * 1e6 >= needed * n) inner += binomialPmf(d, b, t);
    }
    power += binomialPmf(n, d, piD) * inner;
  }
  return power;
}

/** First n reaching the target, and first n from which every larger n (up to nMax) stays at or above it. */
export function minimumPairs(piD: number, delta: number, alpha: number = ALPHA, target: number = TARGET_POWER, nMax: number = N_MAX): {first: number | null; stable: number | null} {
  const table = conditionalTable(piD, delta, alpha, nMax);
  let first: number | null = null;
  let lastBelow = 0;
  for (let n = 1; n <= nMax; n++) {
    if (unconditional(n, piD, table) >= target) {
      if (first === null) first = n;
    } else {
      lastBelow = n;
    }
  }
  return {first, stable: lastBelow < nMax ? lastBelow + 1 : null};
}

/** Classical normal-approximation sample size for McNemar (Connor 1987). */
export function normalApproxPairs(piD: number, delta: number): number {
  const root = Z_975 * Math.sqrt(piD) + Z_80 * Math.sqrt(piD - delta * delta);
  return Math.ceil((root * root) / (delta * delta));
}

const DISCORDANCE = [0.10, 0.15, 0.20, 0.30, 0.40];
const EFFECTS = [0.10, 0.15, 0.20];

function f3(x: number): string { return x.toFixed(3); }
function pct(x: number): string { return `${Math.round(x * 100)} %`; }
function nOrNone(x: number | null): string { return x === null ? `> ${N_MAX}` : String(x); }

export function renderReport(): string {
  const lines: string[] = [];
  lines.push(`Exact two-sided McNemar, alpha = ${ALPHA}, n = ${N_PROTOCOL} pairs, delta = +10 pp`);
  lines.push('');
  lines.push('| Discordance | theta | E[discordant] | Power (exact, D random) | Power (D fixed at round(n*piD)) | Power (significant and observed gain >= 10 pp) |');
  lines.push('|---|---|---|---|---|---|');
  for (const piD of DISCORDANCE) {
    const t = theta(piD, 0.10);
    const dFixed = Math.round(N_PROTOCOL * piD);
    lines.push(`| ${pct(piD)} | ${f3(t)} | ${(N_PROTOCOL * piD).toFixed(1)} | ${f3(mcnemarExactPower(N_PROTOCOL, piD, 0.10))} | ${f3(conditionalPower(dFixed, t))} (D = ${dFixed}) | ${f3(strictRulePower(N_PROTOCOL, piD, 0.10, 0.10))} |`);
  }
  lines.push('');
  lines.push(`Pairs needed for power >= ${TARGET_POWER} (exact search up to n = ${N_MAX}; normal approximation for comparison)`);
  lines.push('');
  lines.push('| Discordance | delta | Power at n = 72 | First n >= 0.8 | n from which power stays >= 0.8 | Normal approximation |');
  lines.push('|---|---|---|---|---|---|');
  for (const delta of EFFECTS) {
    for (const piD of DISCORDANCE) {
      if (delta > piD + 1e-12) continue;
      const {first, stable} = minimumPairs(piD, delta);
      lines.push(`| ${pct(piD)} | +${Math.round(delta * 100)} pp | ${f3(mcnemarExactPower(N_PROTOCOL, piD, delta))} | ${nOrNone(first)} | ${nOrNone(stable)} | ${normalApproxPairs(piD, delta)} |`);
    }
  }
  lines.push('');
  lines.push('Stricter rule (significant and observed gain >= 10 pp) with true delta = +10 pp, by n');
  lines.push('');
  lines.push('| Discordance | n = 72 | n = 144 | n = 288 | n = 576 |');
  lines.push('|---|---|---|---|---|');
  for (const piD of [0.20, 0.30]) {
    lines.push(`| ${pct(piD)} | ${[72, 144, 288, 576].map(n => f3(strictRulePower(n, piD, 0.10, 0.10))).join(' | ')} |`);
  }
  return lines.join('\n') + '\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(renderReport());
}

// Synthetic founding scene of SC-007 annex A1. Every identifier and text is
// invented: no real names, customers or repositories.
import assert from 'node:assert/strict';
import dns from 'node:dns';
import net from 'node:net';

export const scope = {principal: 'fixture-operator', namespace: 'scene-ci'};
export const QUESTION = '¿conviene promover una mejora de CI?';
export const OBSERVED_AT = '2026-12-01T00:00:00.000Z';

// Each text carries a token that appears nowhere else, so absence can be asserted.
export const SOURCES = {
  S1: {group: 'G-A', token: 'zorvex-warm-cache-report',
    text: 'zorvex-warm-cache-report: build time drops 30% on the sample pipeline, assuming the cache is warm.'},
  S2: {group: 'G-A', token: 'zorvex-copy-other-channel',
    text: 'zorvex-copy-other-channel: build time drops 30% on the sample pipeline, assuming the cache is warm.'},
  S3: {group: null, token: 'quillon-cold-cache-correction',
    text: 'quillon-cold-cache-correction: the cache is cold in nightly runs, so the warm-cache assumption does not hold there.'},
  S4: {group: 'G-B', token: 'marbelt-independent-cold-run',
    text: 'marbelt-independent-cold-run: a different pipeline shows a similar drop with a cold cache.'},
  S5: {group: 'G-D', token: 'tessaly-no-clear-drop',
    text: 'tessaly-no-clear-drop: another team measured no clear drop.'},
  // Derived copies for the chain tests of the review fix: no group of their own.
  S6: {group: null, token: 'velkorin-second-hand-copy',
    text: 'velkorin-second-hand-copy: a summary of the copy of the warm-cache report.'},
  S7: {group: null, token: 'ostrand-third-hand-quote',
    text: 'ostrand-third-hand-quote: a quote of the summary of the copy of the warm-cache report.'},
} as const;
export type SourceKey = keyof typeof SOURCES;
export const STATEMENT = 'the CI improvement should be promoted (synthetic claim)';

// Network is denied for the whole test file: any attempt throws and is counted.
const attempts: string[] = [];
export function denyNetwork() {
  const deny = (what: string) => () => { attempts.push(what); throw new Error('network denied: ' + what); };
  (globalThis as {fetch: unknown}).fetch = deny('fetch');
  net.Socket.prototype.connect = deny('net.connect') as never;
  net.connect = deny('net.connect') as never;
  dns.lookup = deny('dns.lookup') as never;
}
export function assertNoNetworkAttempts() {
  assert.deepEqual(attempts, [], 'the slice attempted network access');
}

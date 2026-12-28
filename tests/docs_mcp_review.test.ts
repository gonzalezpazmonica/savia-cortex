import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { proposalHandler } from '../src/mcp_propose.ts';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
import { HANG_MS } from './support/hang.ts';

// Findings of the independent review of the MCP replies (SC-003 annex A2). Synthetic data only.

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(root, path), 'utf8');
const scope = {principal: 'fixture', namespace: 'one'};
type Json = Record<string, any>;

// A public repository states a decision as a rule of the product and its reason, not as what a person said on a day.
const ATTRIBUTED = /\b(operator|owner) decided\b|\b(operator|owner)['’]s decision,?\s+(of\s+)?\d{4}-\d{2}-\d{2}/i;

test('the annexes, sources and tests of the MCP lane attribute no dated decision to a person', () => {
  const files = [
    'docs/specs/SC-003-A1-server-instructions.md', 'docs/specs/SC-003-A2-warnings-and-errors.md',
    'docs/specs/SC-008-A2-form-approval.md', 'docs/specs/SC-009-A1-find-first.md',
    ...readdirSync(join(root, 'src')).filter(name => name.endsWith('.ts')).map(name => `src/${name}`),
    ...readdirSync(join(root, 'tests')).filter(name => name.startsWith('mcp') && name.endsWith('.ts')).map(name => `tests/${name}`),
  ];
  const found = files.flatMap(file => read(file).split('\n')
    .flatMap((line, i) => ATTRIBUTED.test(line) ? [`${file}:${i + 1}`] : []));
  assert.deepEqual(found, []);
});

test('the README says what cortex_status reports', () => {
  const row = read('README.md').split('\n').find(line => line.includes('`cortex_status`'))!;
  assert.doesNotMatch(row, /readiness only/);
  for (const said of [/live notes/, /pending proposals/, /warnings/]) assert.match(row, said);
});

test('the comment on the error table describes the replies the server sends', () => {
  const source = read('src/mcp_schema.ts');
  const comment = source.slice(0, source.indexOf('export const ERROR_TABLE')).split('/**').at(-1)!;
  assert.match(comment, /`error\.data = \{code, action\}`/);
  assert.match(comment, /two text items/);
  assert.doesNotMatch(comment, /one text item/);
});

function handler(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-mcp-review-'));
  const database = join(dir, 'store.sqlite');
  writeFileSync(join(dir, 'scope.json'), JSON.stringify(scope), {mode: 0o600});
  const seed = new Store(database);
  seed.execute(scope, 'observe', {source_ref: 'x', observed_at: '2026-12-01T10:00:00Z', text: 'semilla', idempotency_key: 's'});
  seed.close();
  const records = new Store(database, true);
  // As openProposals does: a proposal is dated with the very time the server fills in.
  let held: number | undefined;
  const proposals = new ProposalStore(join(dir, 'proposals.sqlite'), {mainPath: database, now: () => held ?? Date.now()});
  const stamp = <T>(run: (time: string) => T): T => {
    held = Date.now();
    try { return run(new Date(held).toISOString()); } finally { held = undefined; }
  };
  t.after(() => { records.close(); proposals.close(); rmSync(dir, {recursive: true, force: true}); });
  // Every use of the proposal store opens a transaction on it, and one on the main database.
  let uses = 0;
  const counted = new Proxy(proposals, {get: (target, key) => {
    const value = Reflect.get(target, key) as unknown;
    return typeof value === 'function' ? (...args: unknown[]) => { uses++; return value.apply(target, args); } : value;
  }});
  const handle = proposalHandler({identity: {scope}, records, proposals: counted, stamp, clientInfo: () => undefined,
    diagnostic: () => {}});
  const propose = (extra: Json = {}) =>
    handle({name: 'cortex_propose_observe', arguments: {text: 'una nota que se descarta', ...extra}}) as Json;
  /** Proposes and rejects the same text `times` times. */
  const rejected = (times: number, extra: Json = {}) => {
    const ids: string[] = [];
    for (let i = 0; i < times; i++) {
      const reply = propose(extra);
      assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
      const id = reply.structuredContent.data.proposal_id as string;
      proposals.reject(id, scope);
      ids.push(id);
    }
    return ids;
  };
  return {propose, rejected, uses: () => uses};
}

test('repeating a call does not cost more for every proposal of it that already ended', {timeout: HANG_MS}, t => {
  const h = handler(t);
  const cost = () => {
    const before = h.uses();
    const reply = h.propose();
    assert.notEqual(reply.isError, true, JSON.stringify(reply.content));
    return {uses: h.uses() - before, data: reply.structuredContent.data as Json};
  };
  const ended = h.rejected(2);
  const few = cost();
  const fewAgain = cost();
  assert.deepEqual(fewAgain.data, few.data);
  const many = handler(t);
  const manyEnded = many.rejected(20);
  const before = many.uses();
  const made = many.propose().structuredContent.data as Json;
  const first = many.uses() - before;
  const again = many.propose().structuredContent.data as Json;
  assert.deepEqual(again, made);
  assert.ok(!ended.includes(few.data.proposal_id) && !manyEnded.includes(made.proposal_id));
  assert.equal(first, few.uses, 'a new attempt after 20 ended ones');
  assert.equal(many.uses() - before - first, fewAgain.uses, 'a repeat after 20 ended ones');
});

test('a call that ran out of attempts says to send another key, not to decide pending proposals', {timeout: HANG_MS}, t => {
  const h = handler(t);
  // With a time of its own each repeat is a plain replay, which keeps the hundred attempts quick to make.
  const fixed = {provenance: {observed_at: '2026-12-01T10:00:00Z'}};
  h.rejected(100, fixed);
  const reply = h.propose(fixed);
  assert.deepEqual(reply.structuredContent, {error: 'LIMIT_EXCEEDED'});
  assert.match(reply.content[1].text, /^change: .*idempotency_key/);
});

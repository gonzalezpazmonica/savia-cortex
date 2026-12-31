import { HANG_MS } from './support/hang.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

// SC-009 step 3: the CLI command `find`, beside `search`.
const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-sc009-cli-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scope = join(dir, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'alpha'}));
  const database = join(dir, 'store.sqlite');
  return (command: string, input: unknown) => spawnSync(process.execPath,
    ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', CLI, command, scope, database],
    {encoding: 'utf8', input: JSON.stringify(input), timeout: HANG_MS});
}

test('find answers a natural question that search does not', t => {
  const run = setup(t);
  const saved = run('observe', {source_ref: 'manual/backup.md', observed_at: '2026-12-01T10:00:00Z',
    text: 'Copias de seguridad\nLa restauración recupera una base.', idempotency_key: 'k'});
  assert.equal(saved.status, 0, saved.stderr);
  const question = {query: '¿Cómo se hace la restauración de una base?', limit: 5};
  assert.deepEqual(JSON.parse(run('search', question).stdout), {hits: [], truncated: false});
  const found = run('find', question);
  assert.equal(found.status, 0, found.stderr);
  const answer = JSON.parse(found.stdout);
  assert.equal(answer.outcome, 'matches');
  assert.equal(answer.hits[0].source_ref, 'manual/backup.md');
});

test('find refuses a bad query with the typed code, and the usage names it', t => {
  const run = setup(t);
  const bad = run('find', {query: '   ', limit: 5});
  assert.deepEqual([bad.status, bad.stderr], [1, '{"error":"INVALID_INPUT"}\n']);
  const usage = run('nothing', {});
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^Usage: cortex <observe\|search\|find\|revoke\|export\|restore\|batch\|status\|export-set\|restore-set> /);
});

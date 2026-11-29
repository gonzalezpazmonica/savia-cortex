import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Node.js 22.14.0 and 22.15.1 let the garbage collector finalize a prepared
// statement while an iterator from StatementSync.iterate() still uses it.
// The next step then throws ERR_INVALID_STATE "statement has been finalized".
// Upstream fix: nodejs/node#56840, first released in Node.js 22.16.0.
const VERIFIED_FLOOR = '22.16.0';

function parse(version: string): number[] {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, `unexpected version ${version}`);
  return match.slice(1).map(Number);
}

function atLeast(version: string, floor: string): boolean {
  const [a, b] = [parse(version), parse(floor)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

test('declared engines floor is the verified runtime floor and this runtime meets it', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.engines?.node, '>=' + VERIFIED_FLOOR);
  assert.ok(atLeast(process.version, VERIFIED_FLOOR),
    `Node.js ${process.version} is below the supported floor ${VERIFIED_FLOOR}`);
});

test('runtime keeps an iterated SQLite statement alive across garbage collection', () => {
  const probe = `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t(x INTEGER) STRICT; INSERT INTO t VALUES (1), (2)');
    const rows = db.prepare('SELECT x FROM t ORDER BY x').iterate();
    const seen = [rows.next().value.x];
    globalThis.gc();
    await new Promise(resolve => setImmediate(resolve));
    globalThis.gc();
    seen.push(rows.next().value.x);
    process.stdout.write(JSON.stringify(seen));
  `;
  const run = spawnSync(process.execPath, [
    '--expose-gc', '--disable-warning=ExperimentalWarning', '--input-type=module', '--eval', probe,
  ], {encoding: 'utf8'});
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), [1, 2]);
});

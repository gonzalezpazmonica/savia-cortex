import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runBank } from '../scripts/withdrawal_bank.ts';

// The bank is only worth its zero if it falls when a protection is taken out of src/. Each mutation
// below removes one from a copy of src/; the bank must report undeclared reappearances in it.
const root = fileURLToPath(new URL('..', import.meta.url));
const sdk = createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/client/index.js');
const modules = sdk.slice(0, sdk.lastIndexOf(`${sep}node_modules${sep}`) + '/node_modules'.length);

const MUTATIONS = [
  {name: 'reads stop hiding what derives from a withdrawn source', file: 'claims.ts', family: 'interrupted',
    from: 'return hasClaims(db) ?\n    {sql:', to: 'return false ?\n    {sql:'},
  {name: 'restore ignores the ledger and the manifest', file: 'store.ts', family: 'old-copy',
    from: 'record.version === 1 && withdrawn.has(record.id) ?', to: 'false ?'},
  {name: 'restore accepts a ledger behind the watermark', file: 'store.ts', family: 'refused-restore',
    from: 'if (!present.some(file => marks.every(', to: 'if (false && !present.some(file => marks.every('},
  {name: 'claim views serve a conclusion taken from a withdrawn source', file: 'claims.ts', family: 'conclusion',
    from: 'const statementCut = derived.some(', to: 'const statementCut = false && derived.some('},
];

for (const mutation of MUTATIONS) {
  test(`the bank falls when ${mutation.name}`, {timeout: 600_000}, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'cortex-bank-mutant-'));
    t.after(() => rmSync(dir, {recursive: true, force: true}));
    const copy = join(dir, 'root');
    cpSync(join(root, 'src'), join(copy, 'src'), {recursive: true});
    cpSync(join(root, 'package.json'), join(copy, 'package.json'));
    symlinkSync(modules, join(copy, 'node_modules'));
    const file = join(copy, 'src', mutation.file);
    const source = readFileSync(file, 'utf8');
    assert.equal(source.split(mutation.from).length, 2, `the text to mutate is not in ${mutation.file} exactly once`);
    writeFileSync(file, source.replace(mutation.from, mutation.to));
    const report = await runBank({workdir: join(dir, 'work'), perFamily: 6, families: [mutation.family], src: copy, jobs: 3});
    assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);
  });
}

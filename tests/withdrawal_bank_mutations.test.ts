import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runBank, type Report } from '../scripts/withdrawal_bank.ts';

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

// What the bank has to notice besides the above, each with the finding that proves it did.
type Edit = {file: string; from: string; to: string};
type Probe = {name: string; family: string; edits: Edit[]; expect: (report: Report) => void};

const reappears = (surface: string, instance: string, ...scenarios: string[]) => (report: Report) => {
  const found = report.undeclared.findings.filter(f => f.surface === surface && f.instance === instance)
    .map(f => f.scenario);
  for (const id of scenarios) assert.ok(found.includes(id), `${id}: not noticed on ${surface}: ${JSON.stringify(found)}`);
};
const store = (from: string, to: string): Edit => ({file: 'store.ts', from, to});
const RESTORE = 'return this.restoreLocked(namespace, records, named, version === 2 ? data.watermark as string : undefined);';
const PROBES: Probe[] = [
  {name: 'a refused restore leaves the records written', family: 'refused-restore',
    edits: [store(RESTORE, `try { ${RESTORE} } catch (error) {
      this.transaction(() => { for (const r of records) this.insert(namespace, r); fts.rebuild(this.db, namespace); });
      throw error; }`)],
    expect: reappears('get', 'b', 'refused-restore-00', 'refused-restore-03')},
  {name: 'a cut restore leaves the records written', family: 'old-copy',
    edits: [store('record.version === 1 && withdrawn.has(record.id) ?', 'false ?'),
      store('fts.rebuild(this.db, namespace);\n      this.syncLedgers();',
        'fts.rebuild(this.db, namespace);\n      this.db.exec(\'COMMIT\'); this.db.exec(\'BEGIN IMMEDIATE\');\n      this.syncLedgers();')],
    expect: reappears('get', 'b', 'old-copy-03')},
];

async function mutate(t: TestContext, edits: Edit[], family: string): Promise<Report> {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-bank-mutant-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const copy = join(dir, 'root');
  cpSync(join(root, 'src'), join(copy, 'src'), {recursive: true});
  cpSync(join(root, 'package.json'), join(copy, 'package.json'));
  symlinkSync(modules, join(copy, 'node_modules'));
  for (const edit of edits) {
    const file = join(copy, 'src', edit.file);
    const source = readFileSync(file, 'utf8');
    assert.equal(source.split(edit.from).length, 2, `the text to mutate is not in ${edit.file} exactly once`);
    writeFileSync(file, source.replace(edit.from, () => edit.to));
  }
  return runBank({workdir: join(dir, 'work'), perFamily: 6, families: [family], src: copy, jobs: 2});
}

for (const mutation of MUTATIONS) {
  test(`the bank falls when ${mutation.name}`, {timeout: 600_000}, async t => {
    const report = await mutate(t, [mutation], mutation.family);
    assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);
  });
}

for (const probe of PROBES) {
  test(`the bank falls when ${probe.name}`, {timeout: 600_000}, async t => {
    probe.expect(await mutate(t, probe.edits, probe.family));
  });
}

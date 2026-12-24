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
    from: 'const derived = hasClaims(db);', to: 'const derived = false;'},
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
// Since SC-014 rule 8 reads also hide what the ledger names, a second line behind `restore`. A mutation of
// restore has to remove both, or nothing leaks and there is nothing to notice.
const NO_LEDGER_READS = {file: 'store.ts', from: 'this.checkDamage(false);',
  to: 'this.checkDamage(false); if (namespace) return new Set<string>();'};
const RESTORE = 'return this.restoreLocked(namespace, records, named, version === 2 ? data.watermark as string : undefined);';
const REVOKED = 'return {record_id: id, version: 2, receipt: randomUUID()};';
const READ_TEXT = store('const current = this.db.prepare(\'SELECT rowid, version FROM',
  'const current = this.db.prepare(\'SELECT rowid, version, text FROM');

const leaks = (report: Report) =>
  assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);

const PROBES: Probe[] = [
  {name: 'restore ignores the ledger and the manifest', family: 'old-copy',
    edits: [store('record.version === 1 && withdrawn.has(record.id) ?', 'false ?'), NO_LEDGER_READS], expect: leaks},
  {name: 'a withdrawn text can be stored again', family: 'limit-resave',
    edits: [store('if (found.some(id => !named.has(id))) {', 'if (found.length < 0) {')], expect: leaks},
  {name: 'an old database shows what its ledger names', family: 'limit-file-copy',
    edits: [NO_LEDGER_READS], expect: leaks},
  {name: 'a refused restore leaves the records written', family: 'refused-restore',
    edits: [store(RESTORE, `try { ${RESTORE} } catch (error) {
      this.transaction(() => { for (const r of records) this.insert(namespace, r); fts.rebuild(this.db, namespace); });
      throw error; }`)],
    expect: reappears('get', 'b', 'refused-restore-00', 'refused-restore-03')},
  {name: 'a cut restore leaves the records written', family: 'old-copy',
    edits: [store('record.version === 1 && withdrawn.has(record.id) ?', 'false ?'), NO_LEDGER_READS,
      store('relevance.rebuild(this.db, namespace);\n      this.syncLedgers();',
        'relevance.rebuild(this.db, namespace);\n      this.db.exec(\'COMMIT\'); this.db.exec(\'BEGIN IMMEDIATE\');\n      this.syncLedgers();')],
    expect: reappears('get', 'b', 'old-copy-03')},
  {name: 'the reply to revoke or batch carries the withdrawn text', family: 'direct',
    // Only the first reply: the stored receipt, which a replay gives again, does not carry it.
    edits: [READ_TEXT, store(REVOKED, 'return Object.defineProperty({record_id: id, version: 2, receipt: randomUUID()}, \'echo\', ' +
        '{value: current.text, configurable: true});'),
      store('return {receipt, replayed: false};', 'if (Object.hasOwn(receipt, \'echo\')) ' +
        'Object.defineProperty(receipt, \'echo\', {enumerable: true});\n    return {receipt, replayed: false};'),
      // A batch answers with chosen fields of the receipt.
      {file: 'batch.ts', from: 'receipt: receipt.receipt, replayed,',
        to: 'receipt: receipt.receipt, replayed, echo: (receipt as {echo?: unknown}).echo,'}],
    expect: reappears('reply', 'a', 'direct-00', 'direct-01', 'direct-02')},
  {name: 'revoke prints the withdrawn text on standard error', family: 'direct',
    edits: [READ_TEXT, store(REVOKED, `process.stderr.write(String(current.text)); ${REVOKED}`)],
    expect: reappears('reply', 'a', 'direct-01')},
  {name: 'the reply to withdraw carries the withdrawn text', family: 'direct',
    edits: [
      store('const live: string[] = [];\n          for (const id of targets) {',
        'const live: string[] = [];\n          const echo: unknown[] = targets.map(id => this.db.prepare(\'SELECT text FROM records WHERE namespace=? AND id=?\').get(namespace, id)?.text);\n          for (const id of targets) {'),
      store('claims_marked: marked, receipt: randomUUID()}', 'claims_marked: marked, receipt: randomUUID(), echo}')],
    expect: reappears('reply', 'a', 'direct-03', 'direct-04')},
  {name: 'rebuilding the index loses what was kept', family: 'reindex',
    edits: [{file: 'fts.ts', from: 'WHERE namespace=? AND withdrawn_at IS NULL', to: 'WHERE namespace=? AND 0 AND withdrawn_at IS NULL'}],
    expect: report => assert.ok(report.controlMisses.some(miss => /^reindex-01: a:search:/.test(miss)),
      JSON.stringify(report.controlMisses))},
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

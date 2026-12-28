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
// Each runs only scenarios that detect it, not its whole family: the others add time and no finding.
const root = fileURLToPath(new URL('..', import.meta.url));
const sdk = createRequire(import.meta.url).resolve('@modelcontextprotocol/sdk/client/index.js');
const modules = sdk.slice(0, sdk.lastIndexOf(`${sep}node_modules${sep}`) + '/node_modules'.length);

const MUTATIONS = [
  {name: 'reads stop hiding what derives from a withdrawn source', file: 'claims.ts', scenarios: ['interrupted-02'],
    from: 'const derived = hasClaims(db);', to: 'const derived = false;'},
  {name: 'restore accepts a ledger behind the watermark', file: 'store.ts', scenarios: ['refused-restore-01'],
    from: 'if (!present.some(file => marks.every(', to: 'if (false && !present.some(file => marks.every('},
];

// What the bank has to notice besides the above, each with the finding that proves it did.
type Edit = {file: string; from: string; to: string};
type Probe = {name: string; scenarios: string[]; edits: Edit[]; expect: (report: Seen) => void};
type Seen = {undeclared: Pick<Report['undeclared'], 'findings'>; controlMisses: string[]; invalid: string[]};

const reappears = (surface: string, instance: string, ...scenarios: string[]) => (report: Seen) => {
  const found = report.undeclared.findings.filter(f => f.surface === surface && f.instance === instance)
    .map(f => f.scenario);
  for (const id of scenarios) assert.ok(found.includes(id), `${id}: not noticed on ${surface}: ${JSON.stringify(found)}`);
};
const store = (from: string, to: string): Edit => ({file: 'store.ts', from, to});
// Since SC-014 rule 8 reads also hide what the ledger names, a second line behind `restore`. A mutation of
// restore has to remove both, or nothing leaks and there is nothing to notice.
const NO_LEDGER_READS = {file: 'store.ts', from: 'this.checkDamage(false);',
  to: 'this.checkDamage(false); if (namespace) return new Set<string>();'};
const RESTORE = 'return this.restoreLocked(namespace, bundle, bundle.version === 1 ? undefined : data.watermark as string);';
// Since SC-008 A5 the plan of a restore is made in bundle.ts, and what it writes with a text is checked against the
// marks, also under its own identifier: a mutation of restore has to remove both.
const RESTORE_PLAN: Edit[] = [
  {file: 'bundle.ts', from: '...[...named].filter(id => !replacedHere.has(id))]);',
    to: '...[...named].filter(id => !replacedHere.has(id))].slice(0, 0));'},
  store('rows.filter(row => row.version === 1), this.options);', '[], this.options);')];
const REVOKED = 'return {record_id: id, version: 2, receipt: randomUUID()};';
const READ_TEXT = store('const current = this.db.prepare(\'SELECT rowid, version FROM',
  'const current = this.db.prepare(\'SELECT rowid, version, text FROM');

const leaks = (report: Seen) =>
  assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);

const PROBES: Probe[] = [
  // Since SC-007 A7 the sentence is erased too, so both have to go or there is nothing to serve.
  {name: 'claim views serve a conclusion taken from a withdrawn source', scenarios: ['conclusion-00'],
    edits: [{file: 'claims.ts', from: 'const statementCut = derived.some(', to: 'const statementCut = false && derived.some('},
      {file: 'claims.ts', from: "UPDATE claims SET statement='' WHERE namespace=? AND statement<>''", to: "UPDATE claims SET statement='' WHERE namespace=? AND 0"}],
    expect: leaks},
  {name: 'restore ignores the ledger and the manifest', scenarios: ['old-copy-05'],
    edits: [...RESTORE_PLAN, NO_LEDGER_READS], expect: leaks},
  {name: 'a withdrawn text can be stored again', scenarios: ['limit-resave-00'],
    edits: [store('if (found.some(id => !named.has(id))) {', 'if (found.length < 0) {')], expect: leaks},
  {name: 'an old database shows what its ledger names', scenarios: ['limit-file-copy-00'],
    edits: [NO_LEDGER_READS], expect: leaks},
  {name: 'a refused restore leaves the records written', scenarios: ['refused-restore-00', 'refused-restore-03'],
    edits: [store(RESTORE, `try { ${RESTORE} } catch (error) {
      this.transaction(() => { for (const r of bundle.records) this.insert(namespace, r); fts.rebuild(this.db, namespace); });
      throw error; }`)],
    expect: reappears('get', 'b', 'refused-restore-00', 'refused-restore-03')},
  {name: 'a cut restore leaves the records written', scenarios: ['old-copy-03'],
    edits: [...RESTORE_PLAN, NO_LEDGER_READS,
      store('relevance.rebuild(this.db, namespace);\n      this.syncLedgers();',
        'relevance.rebuild(this.db, namespace);\n      this.db.exec(\'COMMIT\'); this.db.exec(\'BEGIN IMMEDIATE\');\n      this.syncLedgers();')],
    expect: reappears('get', 'b', 'old-copy-03')},
  {name: 'the reply to revoke or batch carries the withdrawn text', scenarios: ['direct-00', 'direct-01', 'direct-02'],
    // Only the first reply: the stored receipt, which a replay gives again, does not carry it.
    edits: [READ_TEXT, store(REVOKED, 'return Object.defineProperty({record_id: id, version: 2, receipt: randomUUID()}, \'echo\', ' +
        '{value: current.text, configurable: true});'),
      store('return {receipt, replayed: false};', 'if (Object.hasOwn(receipt, \'echo\')) ' +
        'Object.defineProperty(receipt, \'echo\', {enumerable: true});\n    return {receipt, replayed: false};'),
      // A batch answers with chosen fields of the receipt.
      {file: 'batch.ts', from: 'receipt: receipt.receipt, replayed,',
        to: 'receipt: receipt.receipt, replayed, echo: (receipt as {echo?: unknown}).echo,'}],
    expect: reappears('reply', 'a', 'direct-00', 'direct-01', 'direct-02')},
  {name: 'revoke prints the withdrawn text on standard error', scenarios: ['direct-01'],
    edits: [READ_TEXT, store(REVOKED, `process.stderr.write(String(current.text)); ${REVOKED}`)],
    expect: reappears('reply', 'a', 'direct-01')},
  {name: 'the reply to withdraw carries the withdrawn text', scenarios: ['direct-03', 'direct-04'],
    edits: [
      store('const live: string[] = [];\n          for (const id of targets) {',
        'const live: string[] = [];\n          const echo: unknown[] = targets.map(id => this.db.prepare(\'SELECT text FROM records WHERE namespace=? AND id=?\').get(namespace, id)?.text);\n          for (const id of targets) {'),
      store('claims_marked: marked, receipt: randomUUID()}', 'claims_marked: marked, receipt: randomUUID(), echo}')],
    expect: reappears('reply', 'a', 'direct-03', 'direct-04')},
  {name: 'rebuilding the index loses what was kept', scenarios: ['reindex-01'],
    edits: [{file: 'fts.ts', from: 'WHERE namespace=? AND withdrawn_at IS NULL', to: 'WHERE namespace=? AND 0 AND withdrawn_at IS NULL'}],
    expect: report => assert.ok(report.controlMisses.some(miss => /^reindex-01: a:search:/.test(miss)),
      JSON.stringify(report.controlMisses))},
];

async function mutate(t: TestContext, edits: Edit[], scenarios: string[]): Promise<Seen> {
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
  const seen: Seen = {undeclared: {findings: []}, controlMisses: [], invalid: []};
  // One at a time: a run of the bank sets variables of this process.
  for (const only of scenarios) {
    const report = await runBank({workdir: join(dir, 'work'), only, src: copy, jobs: 1});
    assert.equal(report.scenarios, 1, `there is no scenario ${only}`);
    seen.undeclared.findings.push(...report.undeclared.findings);
    seen.controlMisses.push(...report.controlMisses);
    seen.invalid.push(...report.invalid);
  }
  return seen;
}

for (const mutation of MUTATIONS) {
  test(`the bank falls when ${mutation.name}`, {timeout: 600_000}, async t => {
    const report = await mutate(t, [mutation], mutation.scenarios);
    assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);
  });
}

for (const probe of PROBES) {
  test(`the bank falls when ${probe.name}`, {timeout: 600_000}, async t => {
    probe.expect(await mutate(t, probe.edits, probe.scenarios));
  });
}

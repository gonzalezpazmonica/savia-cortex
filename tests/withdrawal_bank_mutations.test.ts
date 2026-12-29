import { HANG_MS } from './support/hang.ts';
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

// Family «same phrase»: a way of storing that does not look, or a mark that takes the kind in again. Each is seen
// as a retired phrase stored on that way. Between them, `same-phrase-00` and `-01` change the kind on every way.
const returns = (...ways: string[]) => (report: Seen) => {
  for (const way of ways) {
    assert.ok(report.undeclared.findings.some(f => f.surface === `save-${way}`),
      `not noticed on ${way}: ${JSON.stringify([report.undeclared.findings.map(f => f.surface), report.invalid])}`);
  }
};
const SAME = ['same-phrase-00'];
const UNCHECKED = store('const answer = this.checkWithdrawn(scope.namespace, text, despite, replaces, replacing && waits);',
  'const answer = operation === \'unchecked\' ? [] : this.checkWithdrawn(scope.namespace, text, despite, replaces, replacing && waits);');
const unchecked = (from: string, to: string) => [UNCHECKED, store(from, to)];
PROBES.push(
  {name: 'the mark takes the kind in again', scenarios: ['same-phrase-00', 'same-phrase-01'], edits: [
    store('this.checkWithdrawn(scope.namespace, text, despite, replaces, replacing && waits)',
      'this.checkWithdrawn(scope.namespace, String(labels.kind) + \' \' + text, despite, replaces, replacing && waits)'),
    {file: 'ledger.ts', from: 'markOf(ring.current, ring.keys.get(ring.current)!, namespace, text)};',
      to: 'markOf(ring.current, ring.keys.get(ring.current)!, namespace, String(db.prepare(' +
        '\'SELECT kind FROM records WHERE namespace=? AND id=?\').get(namespace, id)?.kind) + \' \' + text)};'},
  ], expect: returns('store', 'batch', 'accept', 'correct')},
  {name: 'saving directly does not look', scenarios: SAME, edits: unchecked(
    'return this.write(...this.observeItem(scope, observeFields(data)));',
    'return this.write(...this.observeItem(scope, observeFields(data), \'unchecked\'));'), expect: returns('store')},
  {name: 'a batch does not look', scenarios: SAME, edits: unchecked(
    'observe: item => this.keyed(...this.observeItem(scope, item)),',
    'observe: item => this.keyed(...this.observeItem(scope, item, \'unchecked\')),'), expect: returns('batch')},
  {name: 'accepting a proposal does not look', scenarios: SAME, edits: unchecked(
    'this.observeItem(scope, item, \'accept\', door, replaced.length > 0)',
    'this.observeItem(scope, item, replaced.length === 0 ? \'unchecked\' : \'accept\', door, replaced.length > 0)'), expect: returns('accept')},
  // A correction looks twice: before it says that there is a similar note, and when it stores its own.
  {name: 'a correction does not look', scenarios: SAME, edits: [
    store('if (replaced.length > 0) this.checkWithdrawn(scope.namespace, item.text, item.despite, true);', ''),
    ...unchecked('this.observeItem(scope, item, \'accept\', door, replaced.length > 0)',
      'this.observeItem(scope, item, replaced.length === 0 ? \'accept\' : \'unchecked\', door, replaced.length > 0)')], expect: returns('correct')},
  {name: 'restoring does not look', scenarios: SAME, edits: [
    store('checkRestored(this.db, this.ledger, namespace,', 'if (namespace === \'\') checkRestored(this.db, this.ledger, namespace,'),
  ], expect: returns('restore')},
  {name: 'retiring leaves the history where it was', scenarios: ['correction-00', 'correction-01'], edits: [
    store('if (replaced !== undefined) history.erase(this.db, namespace, name);', ''),
    // The table that says why a note left refuses it too.
    {file: 'history.ts', from: "OR (NEW.how='withdrawn' AND EXISTS (SELECT 1 FROM superseded_texts WHERE namespace=NEW.namespace AND id=NEW.id))", to: ''},
  ], expect: reappears('database', 'a', 'correction-00', 'correction-01')},
);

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
  test(`the bank falls when ${mutation.name}`, {timeout: HANG_MS}, async t => {
    const report = await mutate(t, [mutation], mutation.scenarios);
    assert.ok(report.undeclared.findings.length > 0, `the bank did not notice: ${JSON.stringify(report.invalid)}`);
  });
}

for (const probe of PROBES) {
  test(`the bank falls when ${probe.name}`, {timeout: HANG_MS}, async t => {
    probe.expect(await mutate(t, probe.edits, probe.scenarios));
  });
}

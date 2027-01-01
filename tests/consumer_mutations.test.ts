// The tests of docs/contracts/consumers.md are only worth their green if each falls when its promise is
// broken. Each mutation below breaks one promise in a copy of src/; the test of that number must fail there.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FLAGS } from './support/consumer.ts';
import { HANG_MS } from './support/hang.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const SUITE = 'tests/consumer_contract.test.ts';
const COPIED = ['package.json', 'src', 'docs/contracts/consumers.md', SUITE, 'tests/support/consumer.ts', 'tests/support/hang.ts'];

type Mutation = [promise: string, breaks: string, file: string, from: string, to: string];
const RESTORE_TARGET = `if (['records', 'receipts', 'claims', 'sources', 'criteria', 'control_questions'].some(table => this.db.prepare(\`SELECT 1 FROM \${table} LIMIT 1\`).get())) {`;
const RESTORE = 'return this.restoreLocked(namespace, bundle, bundle.version === 1 ? undefined : data.watermark as string);';
const READ = 'return this.reader(scope)[operation](input, budget);';
const STATUS_OPENS = 'new Store(databasePath, command === \'status\' || command === \'read\',';

const MUTATIONS: Mutation[] = [
  ['P01', 'an expired scope still works', 'cli.ts',
    "if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');\n  const {scope} = identity;",
    "if (false) throw new CortexError('IDENTITY_EXPIRED');\n  const {scope} = identity;"],
  ['P02', 'batch answers its rows in another order', 'batch.ts',
    'return {observe: stored.map(shown),', 'return {observe: stored.map(shown).reverse(),'],
  ['P03', 'a repeated batch does not say it was replayed', 'store.ts',
    'as Receipt, replayed: true};', 'as Receipt, replayed: false};'],
  ['P04', 'a refused batch keeps the notes before the refusal', 'store.ts',
    'observe: item => this.keyed(...this.observeItem(scope, item)),',
    `observe: item => {
        const done = this.keyed(...this.observeItem(scope, item));
        this.db.exec('COMMIT');
        this.db.exec('BEGIN IMMEDIATE');
        return done;
      },`],
  ['P05', 'batch takes fewer items', 'batch.ts', 'MAX_BATCH_ITEMS = 500;', 'MAX_BATCH_ITEMS = 10;'],
  ['P06', 'observe rewrites the text', 'store.ts',
    'text: bounded(data.text, 65536), idempotency_key', 'text: bounded(data.text, 65536).normalize(\'NFKD\'), idempotency_key'],
  ['P07', 'export seals something else', 'bundle.ts',
    'const result = {...bundle, sha256: sha(bundle)};', 'const result = {...bundle, sha256: sha(records)};'],
  ['P08', 'export over the limit fails with another code', 'bundle.ts',
    'return exportLimit(Number(row.n));', 'return new CortexError(\'UNAVAILABLE\', String(row.n));'],
  ['P09', 'restore does not read the ledger', 'store.ts',
    'return ledgers.ledgerNames(this.ledger, [...read.keys()], namespace);', 'return {withdrawn: new Set(), replaced: new Map()};'],
  ['P10', 'restore writes into a database that holds data', 'store.ts', RESTORE_TARGET, 'if (false) {'],
  ['P11', 'restore takes the watermark of the bundle when the operator gives none', 'store.ts',
    'const required = process.env.CORTEX_WITHDRAWAL_WATERMARK;',
    'const required = process.env.CORTEX_WITHDRAWAL_WATERMARK ?? carried;'],
  ['P11', 'a restore refused at the ledger leaves the records written', 'store.ts', RESTORE,
    `try { ${RESTORE} } catch (error) {
          if ((error as CortexError).code === 'UNAVAILABLE') {
            this.transaction(() => { for (const record of bundle.records) this.insert(namespace, record); });
          }
          throw error;
        }`],
  ['P12', 'status never says near_limit', 'bundle.ts', 'state: near ? \'near_limit\' : \'ok\',', 'state: \'ok\','],
  ['P13', 'status creates a database', 'cli.ts',
    STATUS_OPENS, 'new Store(databasePath, command === \'read\','],
  ['P14', 'a first search does not create the database', 'cli.ts',
    STATUS_OPENS, `${STATUS_OPENS.slice(0, -1)} || command === 'search',`],
  ['P15', 'search never says it was truncated', 'reads.ts',
    'truncated: rows.length > limit};', 'truncated: false};'],
  ['P16', 'search gives the oldest first', 'reads.ts',
    'ORDER BY recorded_at DESC, id ASC LIMIT ?', 'ORDER BY recorded_at ASC, id ASC LIMIT ?'],
  ['P17', 'search drops the brackets of the query', 'reads.ts',
    'hiddenByLedger} = context;\n  const query = bounded(data.query, 1024);', 'hiddenByLedger} = context;\n  const query = bounded(data.query, 1024).replace(/[[\\]]/g, \'\');'],
  ['P18', 'find takes a shorter query', 'reads.ts',
    'transaction} = context;\n  const query = bounded(data.query, 1024);', 'transaction} = context;\n  const query = bounded(data.query, 64);'],
  ['P19', 'get answers a withdrawn record with an empty text, not null', 'reads.ts',
    'text: record.text, withdrawn_at', 'text: record.text ?? \'\', withdrawn_at'],
  ['P20', 'a reply that worked drops its warnings', 'cli.ts',
    'if (done || warning.warning !== \'WITHDRAWAL_LEDGER_DAMAGED\')', 'if (!done)'],
  ['P21', 'bad usage exits 1', 'cli.ts',
    '<scope.json> <database>\\n`);\n    process.exitCode = 2;', '<scope.json> <database>\\n`);\n    process.exitCode = 1;'],
  ['P22', 'the ledger has another name', 'ledger.ts',
    'return [path + \'.withdrawn\', join(', 'return [path + \'.ledger\', join('],
  ['P23', 'a scope never runs out', 'identity.ts',
    'const expired = identity.expiresAt !== null && now() >= identity.expiresAt;', 'const expired = false;'],
  ['P24', 'a read-only store opens the database to write', 'store.ts',
    'new DatabaseSync(path, {readOnly});', 'new DatabaseSync(path);'],
  ['P25', 'get leaves out withdrawn_at', 'reads.ts',
    'text: record.text, withdrawn_at: record.withdrawn_at};', 'text: record.text};'],
  ['P26', 'an importer gets the oldest first', 'store.ts', READ,
    `{
      const reply = this.reader(scope)[operation](input, budget);
      if (this.readOnly) reply.hits.reverse();
      return reply;
    }`],
  ['P27', 'find does not work on a read-only store', 'store.ts', READ,
    `{ if (operation === 'find' && this.readOnly) throw new CortexError('UNAVAILABLE'); ${READ} }`],
  ['P28', 'status of an importer has no state', 'store.ts',
    'return {backup: this.backupStatus(scope)};', 'return {backup: this.readOnly ? {} : this.backupStatus(scope)};'],
  ['P29', 'readBudget ignores the work cap', 'mcp_budget.ts',
    'setting(env.CORTEX_MCP_WORK_CAP,', 'setting(undefined,'],
  ['P29', 'execute ignores the deadline', 'reads.ts',
    `if (budget && performance.now() - started > budget.deadlineMs) throw new CortexError('DEADLINE_EXCEEDED');
  // Literal text`, '// Literal text'],
  ['P30', 'an older database is not said', 'ledger.ts',
    'ledger.warnings.push({warning: \'WITHDRAWN_BY_LEDGER\', record_ids: [...hidden]',
    'void ({warning: \'WITHDRAWN_BY_LEDGER\', record_ids: [...hidden]'],
  ['P31', 'a withdrawn record loses its row', 'store.ts', 'this.erased.push({namespace, id: name});',
    `this.db.prepare('DELETE FROM records WHERE namespace=? AND id=?').run(namespace, name);
      this.erased.push({namespace, id: name});`],
  ['P32', 'read does not count the earlier versions of a note', 'reads.ts',
    "at(-1)?.how === 'replaced').length", "at(-1)?.how === 'withdrawn').length"],
  ['P33', 'a plain export carries the replaced texts', 'bundle.ts', 'const text = withHistory && ', 'const text = '],
];

// A copy of what the tests of the page need, with at most one mutation in it.
function copy(t: TestContext, mutation?: Mutation) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-consumer-mutation-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  for (const path of COPIED) cpSync(join(root, path), join(dir, path), {recursive: true});
  if (mutation) {
    const [, , file, from, to] = mutation;
    const source = readFileSync(join(dir, 'src', file), 'utf8');
    assert.equal(source.split(from).length, 2, `the text to mutate is not exactly once in src/${file}: ${from}`);
    writeFileSync(join(dir, 'src', file), source.replace(from, () => to));
  }
  return dir;
}

// The tests of the page on that copy, as a run of its own and not as part of this one.
function suite(dir: string, only?: string) {
  const {NODE_TEST_CONTEXT, ...env} = process.env;
  const args = [...FLAGS, '--test', '--test-reporter=tap', ...(only ? [`--test-name-pattern=^${only} `] : []), SUITE];
  return new Promise<{failed: boolean; report: string}>((done, broken) => {
    execFile(process.execPath, args, {cwd: dir, env, maxBuffer: 1 << 26, timeout: HANG_MS}, (error, stdout, stderr) => {
      if (error && error.code !== 1) broken(error);
      else done({failed: error !== null, report: stdout + stderr});
    });
  });
}

describe('the tests of the page for consumers', {concurrency: 4}, () => {
  test('pass on an unchanged copy', async t => {
    const {failed, report} = await suite(copy(t));
    assert.equal(failed, false, report);
  });

  test('have a mutation for every promise', () => {
    const page = readFileSync(join(root, 'docs/contracts/consumers.md'), 'utf8');
    const written = [...page.matchAll(/^- \*\*(P\d\d)\*\* /gm)].map(match => match[1]);
    assert.deepEqual([...new Set(MUTATIONS.map(([id]) => id))].toSorted(), written.toSorted());
  });

  for (const mutation of MUTATIONS) {
    const [id, breaks] = mutation;
    test(`${id} fails when ${breaks}`, async t => {
      const {failed, report} = await suite(copy(t, mutation), id);
      assert.ok(failed, `the mutation survived\n${report}`);
      // Red because the test saw the broken promise, not because the copy does not load.
      assert.match(report, new RegExp(`^not ok \\d+ - ${id} `, 'm'), report);
      assert.match(report, /ERR_ASSERTION/, report);
      assert.doesNotMatch(report, /SyntaxError \[|ERR_INVALID_TYPESCRIPT_SYNTAX|ERR_MODULE_NOT_FOUND/, report);
    });
  }
});

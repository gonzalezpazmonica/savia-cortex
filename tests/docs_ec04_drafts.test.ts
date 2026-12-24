import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { ProposalStore } from '../src/proposal_store.ts';
import { Store } from '../src/store.ts';
// SC-007 A5: supplies the retained watermark; the empty target writes its own empty ledger.
import './support/restore_gate.ts';

// The unsigned EC-04 drafts are what the operator decides on: what they state about the code must hold.
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const draft = () => read('docs/contracts/drafts/EC-04-S5-S7-draft.md');
const row = (text: string, start: string) => {
  const line = text.split('\n').find((l) => l.startsWith(start));
  assert.ok(line, `row ${start} present`);
  return line;
};

test('revocation by expires_at needs a server restart, and the draft says so (r1 P1-1)', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-drafts-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopeFile = join(dir, 'scope.json');
  const database = join(dir, 'cortex.db');
  const scope = {principal: 'fixture', namespace: 'one'};
  writeFileSync(scopeFile, JSON.stringify(scope));
  new Store(database).close();
  const open = async () => {
    const client = new Client({name: 'drafts-test', version: '0'});
    await client.connect(new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'ignore',
      args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', 'src/mcp.ts', scopeFile, database]}));
    t.after(() => client.close());
    return client;
  };
  const search = async (client: Client) => client.callTool(
    {name: 'cortex_search', arguments: {query: 'release', limit: 5}}, CallToolResultSchema);

  const running = await open();
  writeFileSync(scopeFile, JSON.stringify({...scope, expires_at: '2000-01-01T00:00:00Z'}));
  assert.notEqual((await search(running)).isError, true, 'the running server does not reread the scope file');
  const relaunched = await search(await open());
  assert.equal(relaunched.isError, true);
  assert.match(JSON.stringify(relaunched.content), /IDENTITY_EXPIRED/);

  const stopAll = row(draft(), '| Stop everything from that identity');
  assert.match(stopAll, /stop or restart every running server/);
  assert.match(stopAll, /reads the scope file only at launch/);
  assert.match(stopAll, /CLI[^|]*same file/);
  assert.match(row(draft(), '| Stop proposals now'), /stop the running server/i);
});

test('the operator is asked for the SC-008 amendment that the draft requires, with its text (r1 P1-2)', () => {
  const annex = read('docs/specs/SC-008-A1-acceptance-gaps.md');
  assert.match(annex, /\*\*Status:\*\* APPROVED \(2026-12-24/);
  assert.match(annex, /EC-04-S5b-S7-grant\.md/);
  for (const gap of ['G1', 'G2', 'G4', 'G5', 'G6']) assert.match(annex, new RegExp(`^### ${gap} `, 'm'), gap);
  const ask = row(read('docs/contracts/drafts/operadora-propuestas.md'), '| 7 |');
  assert.match(ask, /SC-008/);
  assert.match(ask, /SC-008-A1-acceptance-gaps\.md/);
  assert.match(ask, /no se puede conceder/);
  assert.match(row(draft(), '2. SC-008 approved'), /SC-008-A1-acceptance-gaps\.md/);
});

test('A2 says that the watermark of a replay is the current one, not part of the receipt (r1 P2-1)', () => {
  const annex = read('docs/specs/SC-006-A2-withdrawal-gate-restore.md');
  assert.match(annex, /watermark is the one in force when the reply is made and is not part of the original receipt/);
  assert.match(annex, /identical replay returns the same `receipt`/);
});

test('a crash between apply and mark cannot end as expired, rejected or failed (r1 P2-2)', () => {
  const gap = row(read('docs/contracts/drafts/G2-proposal-gaps.md'), '| G15 |');
  assert.match(gap, /src\/proposal_store\.ts:269-272/);
  assert.match(gap, /src\/proposal_store\.ts:334-342/);
  assert.match(gap, /src\/proposal_store\.ts:346-350/);
  const annex = read('docs/specs/SC-008-A1-acceptance-gaps.md');
  assert.match(annex, /^### G15 /m);
  assert.match(annex, /looks up the apply receipt of every `PENDING` proposal/);
  assert.match(row(draft(), '- crash between apply and state update'), /expiry, a rejection and a restore/);
  assert.match(row(draft(), '| S5b |'), /G15/);
  assert.match(row(draft(), '2. SC-008 approved'), /G15/);
});

test('regularising #84 confirms every open point of A5, and the operator is told (r1 P2-3)', () => {
  const entry = row(read('docs/contracts/drafts/EC-06-A5-coverage-draft.md'), '- **Entry:**');
  assert.match(entry, /whether the manifest lists the reason record identifier/);
  assert.match(row(read('docs/contracts/drafts/operadora-propuestas.md'), '| 5 |'), /exige confirmar los puntos abiertos/);
});

test('the queue is discarded with the server stopped (r1 P2-4)', () => {
  assert.match(row(draft(), '| Discard the queue'), /With the server stopped/);
  assert.match(row(draft(), '| Discard the queue'), /keeps writing to the deleted file/);
});

test('G4 and G10 describe the code as it is (r1 P2-5)', () => {
  const gaps = read('docs/contracts/drafts/G2-proposal-gaps.md');
  assert.match(read('src/identity.ts').split('\n')[40], /^export function isExpired/);
  assert.match(row(gaps, '| G4 |'), /`src\/identity\.ts:34-36` \(now `src\/identity\.ts:41-46`\)/);
  const g10 = row(gaps, '| G10 |');
  // The row cites lines of the commit it names; here only the claim is checked against the code.
  assert.match(read('src/proposal_store.ts'), /list\(filter: \{namespace\?/);
  assert.match(g10, /`list` filters by namespace only when asked/);
  assert.match(g10, /`show` and `reject` have no filter/);
});

// r2: recovery must not need exceptions to what SC-008 already approved.
const annexSection = (gap: string) => {
  const found = read('docs/specs/SC-008-A1-acceptance-gaps.md').split(/^(?=##)/m).find((s) => s.startsWith(`### ${gap} `));
  assert.ok(found, `section ${gap} present`);
  return found;
};

test('recovery after a crash adds no claim and no exception to expiry or restore (r2 P2-1)', () => {
  const g15 = annexSection('G15');
  assert.doesNotMatch(read('docs/specs/SC-008-A1-acceptance-gaps.md'), /claimed proposal|OUTCOME_UNKNOWN/);
  assert.match(g15, /before expiry, rejection or restore invalidation/);
  assert.match(g15, /no new state, column or claim/);
  assert.match(g15, /holds the write transaction of the proposal store/);
  assert.match(g15, /criterion 13/i);
  assert.match(g15, /Limit:/);
  assert.match(row(draft(), '| S5b |'), /receipt check/);
  assert.doesNotMatch(draft(), /acceptance claim/);
});

test('the decision page tells the operator every change of the annex, with an example (r2 P2-1)', () => {
  const page = read('docs/contracts/drafts/operadora-propuestas.md');
  assert.match(row(page, '| 7 |'), /se interrumpe/);
  const changes = page.split(/^(?=## )/m).find((s) => s.startsWith('## Qué cambia si apruebas la enmienda'));
  assert.ok(changes, 'section of changes present');
  for (const told of [/se borra/, /caducad/, /mismo fichero de permisos/, /a nombre de/, /una sola base/,
    /restauras/, /se interrumpe/, /aunque hayan pasado los 7 días/, /Ejemplo/, /No se detecta/]) {
    assert.match(changes, told);
  }
});

test('a restore into the same empty base is caught without the variable (r2 P2-2)', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-drafts-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const scopeFile = join(dir, 'scope.json');
  const database = join(dir, 'cortex.db');
  const queue = join(dir, 'proposals.db');
  const scope = {principal: 'fixture', namespace: 'one'};
  writeFileSync(scopeFile, JSON.stringify(scope));
  const source = new Store(join(dir, 'source.db'));
  const bundle = source.execute(scope, 'export', {});
  source.close();
  new Store(database).close();
  const proposals = new ProposalStore(queue, {mainPath: database});
  t.after(() => proposals.close());
  const {proposal_id} = proposals.create(scope, 'observe', {text: 'synthetic note', idempotency_key: 'k',
    expected_version: 0, provenance: {source_ref: 'fixture', observed_at: '2026-01-01T00:00:00Z'}});
  const env = {...process.env};
  delete env.CORTEX_PROPOSALS_DB;
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
    'src/cli.ts', 'restore', scopeFile, database], {cwd: root, env, input: JSON.stringify(bundle)});
  assert.equal(proposals.show(proposal_id).state, 'FAILED', 'the gap G7 described is closed by the restore mark');
  assert.equal(proposals.show(proposal_id).failure_code, 'NAMESPACE_RESTORED');

  const gap = row(read('docs/contracts/drafts/G2-proposal-gaps.md'), '| G7 |');
  assert.match(gap, /same empty database/);
  assert.doesNotMatch(gap, /With G6, `accept` refuses them anyway/);
  assert.match(annexSection('G6'), /every restore replaces it/);
});

test('the annex says how the database is recognised and that restore is not refused (r2 P2-3)', () => {
  const g6 = annexSection('G6');
  assert.match(g6, /real path/);
  assert.match(g6, /restore mark/);
  assert.match(g6, /`restore` is never refused/);
});

// r3: #84 was merged into main as d862ddc, with head bf5c60b.
test('the drafts treat #84 as merged, at the head that was merged (r3 P2-1)', () => {
  const ask = row(read('docs/contracts/drafts/operadora-propuestas.md'), '| 5 |');
  assert.match(ask, /ya está fusionada/);
  assert.match(ask, /Revertir la fusión/);
  assert.doesNotMatch(ask, /Cerrarla/);
  const coverage = read('docs/contracts/drafts/EC-06-A5-coverage-draft.md');
  assert.match(row(coverage, '- **Scope:**'), /`bf5c60b`.*`d862ddc`/);
  assert.match(row(coverage, '- **Evidence held**'), /`bf5c60b`/);
  assert.match(row(coverage, '- **Rollback:**'), /`d862ddc`/);
  assert.doesNotMatch(coverage, /new commit on that PR|merged by a human or closed|two rare cases noted/);
  assert.match(row(draft(), '5. PR #84'), /merged.*`d862ddc`/);
  assert.doesNotMatch(draft(), /merged or closed/);
  const status = row(read('docs/specs/SC-006-A2-withdrawal-gate-restore.md'), '**Status:**');
  assert.match(status, /merged as `d862ddc`/);
  assert.doesNotMatch(status, /is to be merged|If it is closed/);
});

const changesForOperator = () => {
  const found = read('docs/contracts/drafts/operadora-propuestas.md').split(/^(?=## )/m)
    .find((s) => s.startsWith('## Qué cambia si apruebas la enmienda'));
  assert.ok(found, 'section of changes present');
  return found;
};

test('a database without a mark gets no proposal store, so a first mark is never read as a restore (r3 P2-2)', () => {
  const g6 = annexSection('G6');
  assert.match(g6, /only created for a database that already has a mark/);
  assert.match(g6, /lists no proposal tool and creates no store/);
  assert.match(row(draft(), '- a database without a restore mark'), /not end as `NAMESPACE_RESTORED`/);
  assert.match(changesForOperator(), /antes de que el asistente pueda proponer/);
});

test('the annex declares the approved sentence it changes and that a new mark ends the whole queue (r3 P2-3)', () => {
  const annex = read('docs/specs/SC-008-A1-acceptance-gaps.md');
  const approved = 'Only the local channel moves a proposal out of `PENDING`.';
  assert.ok(read('docs/specs/SC-008-mcp-proposals.md').includes(approved), 'the sentence is in the approved text');
  assert.ok(annex.includes(approved), 'the annex quotes the sentence it changes');
  assert.doesNotMatch(annex, /No approved text changes/);
  assert.match(annexSection('G15'), /including those of the MCP server/);
  assert.match(annexSection('G6'), /`PENDING` proposal of every namespace/);
  assert.match(annexSection('G6'), /wider than SC-008/);
  assert.match(changesForOperator(), /también lo de otros espacios/);
});

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// Keeps the SC-005 capability ledger in docs/plans/reuse-ledger.md complete and reviewable.
// Paths after `$V/` or another directory belong to the inspected candidate, not to this repository.
const root = fileURLToPath(new URL('..', import.meta.url));
const ledger = readFileSync(`${root}docs/plans/reuse-ledger.md`, 'utf8');

const CAPABILITIES = [
  'Storage', 'ACL', 'History', 'Revocation', 'Retrieval',
  'Backup and restore', 'Export', 'MCP', 'Offline',
];
const CANDIDATES = ['SQLite/FTS5', 'Savia Vaults'];
const DISPOSITIONS = new Set(['DIRECT', 'ADAPT', 'EXTRACT', 'GAP', 'UNKNOWN', 'REJECT']);
const COLUMNS = [
  'Capability', 'Candidate', 'Pinned source', 'License', 'Consumer',
  'Command', 'Result', 'Disposition', 'Owner and next step',
];
const VAULTS_PIN = '16575017e5099e7b47d7a31ebfb6b00591ae6d1b';

function cells(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(' | ').map(cell => cell.trim());
}

function capabilityRows(): Record<string, string>[] {
  const start = ledger.indexOf('## Capability ledger (SC-005)');
  assert.notEqual(start, -1, 'ledger has a "## Capability ledger (SC-005)" section');
  const lines = ledger.slice(start).split('\n').filter(line => line.startsWith('|'));
  assert.deepEqual(cells(lines[0]), COLUMNS);
  return lines.slice(2).map(line => {
    const values = cells(line);
    assert.equal(values.length, COLUMNS.length, `row has ${COLUMNS.length} cells: ${line}`);
    return Object.fromEntries(COLUMNS.map((column, i) => [column, values[i]]));
  });
}

test('capability ledger covers every SC-005 capability for SQLite/FTS5 and Vaults once', () => {
  const keys = capabilityRows().map(row => `${row.Capability} / ${row.Candidate}`);
  const expected = CAPABILITIES.flatMap(cap => CANDIDATES.map(cand => `${cap} / ${cand}`));
  assert.deepEqual([...keys].sort(), [...expected].sort());
});

test('each capability row records source, license, consumer, command, result and disposition', () => {
  for (const row of capabilityRows()) {
    const label = `${row.Capability} / ${row.Candidate}`;
    for (const column of COLUMNS) assert.notEqual(row[column], '', `${label}: ${column} is empty`);
    assert.match(row.License, /\]\(https:\/\/[^)]+\)/, `${label}: license location is linked`);
    assert.match(row.Command, /`[^`]+`/, `${label}: command is literal`);
    assert.ok(DISPOSITIONS.has(row.Disposition), `${label}: disposition ${row.Disposition}`);
    if (row.Candidate === 'Savia Vaults') {
      // Savia is not public since 2026-12-29: path and commit in text, never a link nobody can open.
      assert.match(row['Pinned source'], /`projects\/savia-vaults\/[^`]+`/, `${label}: source path named`);
      assert.ok(row['Pinned source'].endsWith(`at \`${VAULTS_PIN}\``), `${label}: Vaults pinned as in ADR-002`);
      assert.doesNotMatch(row['Pinned source'], /https?:/, `${label}: no link to a private repository`);
    } else {
      assert.match(row['Pinned source'], /\/blob\/[0-9a-f]{40}\//, `${label}: source pinned to a commit`);
      assert.match(row['Pinned source'], /Node\.js 22\.23\.3.*SQLite 3\.51\.3/, `${label}: runtime pinned`);
    }
    if (row.Disposition === 'UNKNOWN') {
      assert.match(row['Owner and next step'], /Owner: [^.]+\..*Next: \S/, `${label}: owner and next step`);
    }
    if (row.Disposition === 'GAP') {
      assert.match(row.Result, /Boundary: \S/, `${label}: GAP states its inspection boundary`);
    }
  }
});

test('repository paths named in ledger commands exist', () => {
  for (const row of capabilityRows()) {
    for (const [path] of row.Command.matchAll(/(?<![\w$/])(?:tests|scripts|src)\/[\w./-]+\.(?:ts|py|sh)\b/g)) {
      assert.ok(existsSync(`${root}${path}`), `${row.Capability} / ${row.Candidate}: ${path} exists`);
    }
  }
});

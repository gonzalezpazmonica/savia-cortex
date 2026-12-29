import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// A public repository states a decision as a rule of the product and its reason, not as what a person did on a
// day. A list of files to watch let such lines arrive from another lane: every text file is read.

const root = fileURLToPath(new URL('..', import.meta.url));
const SELF = 'tests/docs_attribution.test.ts';
const DATE = String.raw`20\d\d-\d\d-\d\d`;
const WHO = String.raw`(?:operator|owner)`;
const ATTRIBUTED = new RegExp([
  String.raw`\b${WHO} (?:decided|chose)\b`,
  String.raw`\bdecision of (?:the )?${WHO}\b`,
  String.raw`\b${WHO}['’]s decision,?\s+(?:of\s+|on\s+)?${DATE}`,
  String.raw`\b${DATE},? the ${WHO} (?:approved|recorded|accepted|asked)\b`,
  String.raw`\b(?:approved|decided|recorded|accepted)(?: as \w+)? by (?:the )?${WHO}\b.{0,30}${DATE}`,
  String.raw`decisi[oó]n de la operadora|\bla operadora (?:decidi|aprob|pidi)`,
].join('|'), 'i');

// Lines already published in main, counted by file. No new line is added here: it is reworded.
const PUBLISHED: Record<string, number> = {
  'CHANGELOG.md': 4,
  'ROADMAP.md': 3,
  'docs/adr/ADR-003-sqlite-fts5-store.md': 2,
  'docs/contracts/cycles.md': 2,
  'docs/contracts/drafts/operadora-propuestas.md': 1,
  'docs/contracts/receipts/EC-01.md': 1,
  'docs/contracts/receipts/EC-04-S5b-S7-grant.md': 1,
  'docs/contracts/receipts/SC-006-approval.md': 3,
  'docs/plans/delivery.md': 1,
  'docs/specs/SC-003-mcp-stdio.md': 1,
  'docs/specs/SC-006-deterministic-first-slice.md': 1,
  'docs/specs/SC-007-A5-withdrawal-manifest-restore.md': 3,
  'docs/specs/SC-008-mcp-proposals.md': 3,
  'docs/specs/SC-009-relevance-search.md': 1,
  'docs/specs/SC-010-batch-load.md': 1,
  'docs/specs/SC-012-phone-approval-page.md': 1,
  'docs/specs/SC-016-assisted-search.md': 1,
  'research/prototypes/busqueda-asistida/PREREGISTRO.md': 1,
  'research/prototypes/confianza/PREREGISTRO.md': 1,
  'research/prototypes/confianza/RESULTADOS.md': 1,
  'tests/governance_records.test.ts': 1,
};

const files = (dir: string): string[] => readdirSync(dir, {withFileTypes: true}).flatMap(entry => {
  if (entry.name === '.git' || entry.name === 'node_modules') return [];
  const path = join(dir, entry.name);
  if (entry.isDirectory()) return files(path);
  return /\.(md|ts|sh|py|json|yml)$/.test(entry.name) ? [relative(root, path)] : [];
});

test('the pattern knows the ways a dated decision has been attributed', () => {
  for (const line of ['The operator decided on 2026-01-02 that', '**Decision of the operator, 2026-01-02:**',
    "(operator's decision, 2026-01-02)", 'on 2026-01-02 the owner recorded the review', 'Decisión de la operadora']) {
    assert.match(line, ATTRIBUTED);
  }
  for (const line of ["**Status:** PROPOSED (2026-01-02). Merging it is the operator's decision.",
    'PROPOSED (2026-01-02). The operator decides by merging or not.']) assert.doesNotMatch(line, ATTRIBUTED);
});

test('no file of the repository attributes a new dated decision to a person', () => {
  const found = files(root).filter(file => file !== SELF).flatMap(file => {
    const lines = readFileSync(join(root, file), 'utf8').split('\n')
      .flatMap((line, i) => ATTRIBUTED.test(line) ? [`${file}:${i + 1}`] : []);
    return lines.length > (PUBLISHED[file] ?? 0) ? lines : [];
  });
  assert.deepEqual(found, []);
});

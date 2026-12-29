// Checks that the numeric limits the public documentation promises match the
// constants and literals in the merged code. The documents and the sources are
// read as text; nothing in src/ is changed or executed except the exported
// MAX_BUNDLE_BYTES, which is imported.
//
// Each check finds its sentence by pattern, never by line number, so wording
// added elsewhere in the same document does not break it. A sweep then fails if
// a document cites a size, record or result count that no check claims.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { MAX_BUNDLE_BYTES } from '../src/store.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const DOCS = [
  'README.md',
  'docs/plans/reference-preview.md',
  'docs/specs/SC-003-mcp-stdio.md',
  'docs/specs/SC-006-deterministic-first-slice.md',
  'docs/contracts/mcp-v0.md',
];

const read = (path: string) => readFileSync(join(root, path), 'utf8');
// Collapse line wrapping so a sentence can be matched whatever its layout.
const docText = (doc: string) => read(doc).replace(/\s+/g, ' ');

const UNITS: Record<string, number> = {byte: 1, bytes: 1, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3};

// "4,096" -> 4096; "8 MiB" -> 8388608; "64 KiB" -> 65536; "1024 UTF-8 bytes" -> 1024.
function quantity(text: string): number {
  const m = /^([\d,]+(?:\.\d+)?)\s*(?:UTF-8\s+)?([A-Za-z]+)?$/.exec(text.trim());
  assert.ok(m, `cannot read a number from ${JSON.stringify(text)}`);
  const value = Number(m[1].replaceAll(',', ''));
  const unit = m[2]?.toLowerCase();
  if (unit === undefined) return value;
  assert.ok(unit in UNITS, `unknown unit in ${JSON.stringify(text)}`);
  return value * UNITS[unit];
}

// Evaluates the integer expressions the sources use for limits: a literal, a
// product such as `256 * 1024`, or MAX_BUNDLE_BYTES.
function evaluate(expression: string): number {
  const named: Record<string, number> = {MAX_BUNDLE_BYTES};
  return expression.split('*').map(part => part.trim()).reduce((product, part) => {
    if (/^\d+$/.test(part)) return product * Number(part);
    assert.ok(part in named, `cannot evaluate ${JSON.stringify(part)} in ${JSON.stringify(expression)}`);
    return product * named[part];
  }, 1);
}

function codeValue(file: string, pattern: RegExp, name: string): number {
  const m = pattern.exec(read(file));
  assert.ok(m, `${file}: ${name} not found with ${pattern}; update tests/docs_limits.test.ts if the code moved`);
  return evaluate(m[1]);
}

type Target = {name: string; value: () => number};

const code = (file: string, name: string, pattern: RegExp): Target =>
  ({name: `${name} in ${file}`, value: () => codeValue(file, pattern, name)});

const SEARCH_MAX = [
  code('src/reads.ts', 'integer(data.limit, 1, max) in search', /integer\(data\.limit,\s*\d+,\s*([^)]+)\)/),
  code('src/mcp_schema.ts', 'cortex_search inputSchema limit.maximum', /limit:\s*\{[^}]*maximum:\s*([\d* ]+?)\s*[,}]/),
];
const SEARCH_MIN = [
  code('src/reads.ts', 'integer(data.limit, min, 50) in search', /integer\(data\.limit,\s*(\d+),/),
  code('src/mcp_schema.ts', 'cortex_search inputSchema limit.minimum', /limit:\s*\{[^}]*minimum:\s*([\d* ]+?)\s*[,}]/),
];
const QUERY_BYTES = [
  code('src/reads.ts', 'bounded(data.query, n) in search', /bounded\(data\.query,\s*([^)]+)\)/),
  code('src/mcp_schema.ts', 'cortex_search inputSchema query.maxLength', /query:\s*\{[^}]*maxLength:\s*([\d* ]+?)\s*[,}]/),
  code('src/mcp_schema.ts', 'cortex_search inputSchema query.description', /up to (\d+) UTF-8 bytes/),
];
const TEXT_BYTES = [
  code('src/store.ts', 'bounded(data.text, n) in observe', /bounded\(data\.text,\s*([^)]+)\)/),
  code('src/bundle.ts', 'bounded(row.text, n) in record reads', /bounded\(row\.text,\s*([^)]+)\)/),
];
const BUNDLE_RECORDS = [code('src/bundle.ts', 'MAX_BUNDLE_RECORDS', /const MAX_BUNDLE_RECORDS = (\d+);/)];
const BUNDLE_BYTES = [
  {name: 'MAX_BUNDLE_BYTES exported by src/store.ts', value: () => MAX_BUNDLE_BYTES},
  code('src/bundle.ts', 'MAX_BUNDLE_BYTES', /export const MAX_BUNDLE_BYTES = ([^;]+);/),
  code('src/cli.ts', 'stdin cap in readInput (size > ...)', /if \(size > ([^)]+)\) throw new CortexError\('LIMIT_EXCEEDED'\)/),
];

const LABEL_BYTES = [
  code('src/mcp_schema.ts', 'MAX_LABEL_BYTES', /export const MAX_LABEL_BYTES = ([^;]+);/),
  code('src/schema.ts', 'MAX_LABEL_BYTES', /const MAX_LABEL_BYTES = ([^;]+);/),
];
const HISTORY_BYTES = [code('src/mcp_schema.ts', 'MAX_HISTORY_BYTES', /export const MAX_HISTORY_BYTES = ([^;]+);/)];
const TIDY_BATCH_BYTES = [code('src/mcp_tidy.ts', 'MAX_BATCH_BYTES', /const MAX_BATCH_BYTES = ([^;]+);/)];

type Check = {
  doc: string;
  claim: string;
  // The first group is the cited quantity; the whole match is the phrase quoted on failure.
  pattern: RegExp;
  targets: Target[];
  // Present only after an open PR lands; checked when the phrase is there.
  optional?: true;
};

const CHECKS: Check[] = [
  {doc: 'docs/plans/reference-preview.md', claim: 'search result maximum',
    pattern: /returns at most ([\d,]+) results/, targets: SEARCH_MAX},
  {doc: 'docs/plans/reference-preview.md', claim: 'snapshot record cap',
    pattern: /cap snapshots at ([\d,]+) records/, targets: BUNDLE_RECORDS},
  {doc: 'docs/plans/reference-preview.md', claim: 'snapshot size cap (also the stdin cap restore reads)',
    pattern: /cap snapshots at [\d,]+ records and ([\d.,]+ ?[KMG]iB) of JSON/, targets: BUNDLE_BYTES},
  {doc: 'docs/plans/reference-preview.md', claim: 'MCP query size (#12)', optional: true,
    pattern: /queries over ([\d,]+ UTF-8 bytes)/, targets: QUERY_BYTES},
  {doc: 'docs/specs/SC-006-deterministic-first-slice.md', claim: 'search limit minimum',
    pattern: /limit ([\d,]+) ?[–-] ?[\d,]+/, targets: SEARCH_MIN},
  {doc: 'docs/specs/SC-006-deterministic-first-slice.md', claim: 'search limit maximum',
    pattern: /limit [\d,]+ ?[–-] ?([\d,]+)/, targets: SEARCH_MAX},
  {doc: 'docs/specs/SC-006-deterministic-first-slice.md', claim: 'observed text size',
    pattern: /Bound input text to ([\d.,]+ ?(?:[KMG]iB|bytes))/, targets: TEXT_BYTES},
  {doc: 'docs/specs/SC-006-deterministic-first-slice.md', claim: 'query size',
    pattern: /queries to ([\d.,]+ ?(?:[KMG]iB|bytes)) in UTF-8/, targets: QUERY_BYTES},
  {doc: 'docs/contracts/mcp-v0.md', claim: 'kind and project size',
    pattern: /`kind` and `project`, both optional \(1 to ([\d,]+ UTF-8 bytes)\)/, targets: LABEL_BYTES},
  {doc: 'docs/contracts/mcp-v0.md', claim: 'text of one cortex_history reply',
    pattern: /at most \d+ versions and ([\d,]+ KiB) of text/, targets: HISTORY_BYTES},
  {doc: 'docs/contracts/mcp-v0.md', claim: 'text of one cortex_tidy_batch reply',
    pattern: /fewer when the texts add up to more than ([\d,]+ KiB)/, targets: TIDY_BATCH_BYTES},
];

for (const check of CHECKS) {
  test(`${check.doc}: ${check.claim} matches the code`, t => {
    const m = check.pattern.exec(docText(check.doc));
    if (!m) {
      if (check.optional) return t.skip(`phrase not present in ${check.doc}`);
      assert.fail(`${check.doc}: no phrase matches ${check.pattern} (${check.claim}). ` +
        'If the wording changed on purpose, update the pattern in tests/docs_limits.test.ts.');
    }
    const promised = quantity(m[1]);
    for (const target of check.targets) {
      const actual = target.value();
      assert.equal(actual, promised,
        `${check.doc} says "${m[0]}" (${promised}), but ${target.name} is ${actual}`);
    }
  });
}

// Any size, record count or result count in the listed documents must be
// covered by a check above, so a newly cited limit cannot go unverified.
test('every numeric limit cited in the listed documents has a drift check', () => {
  const LIMIT = /\b\d[\d,.]*\s?(?:UTF-8\s+)?(?:[KMG]iB|bytes|records|results)\b|\blimit \d+ ?[–-] ?\d+/g;
  const unclaimed: string[] = [];
  for (const doc of DOCS) {
    const text = docText(doc);
    const claimed: Array<[number, number]> = [];
    for (const check of CHECKS.filter(c => c.doc === doc)) {
      const m = check.pattern.exec(text);
      if (m) claimed.push([m.index, m.index + m[0].length]);
    }
    for (const hit of text.matchAll(LIMIT)) {
      const start = hit.index, end = start + hit[0].length;
      if (!claimed.some(([a, b]) => a <= start && end <= b)) unclaimed.push(`${doc}: "${hit[0]}"`);
    }
  }
  assert.deepEqual(unclaimed, [], 'documented limits without a check in tests/docs_limits.test.ts');
});

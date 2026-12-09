import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

// The EC-04 execution receipt must name every evidence category of the contract
// (docs/contracts/cycles.md, EC-04 Outputs) and say what was missed. The real receipt
// is written by the S8 acceptance run on main; here a synthetic example in
// tests/fixtures holds the shape, and the real one is checked as soon as it exists.

const example = new URL('./fixtures/EC-04-acceptance-example.md', import.meta.url);
const real = new URL('../docs/contracts/receipts/EC-04-acceptance.md', import.meta.url);
const contract = readFileSync(new URL('../docs/contracts/cycles.md', import.meta.url), 'utf8');

const fields: Array<[string, RegExp]> = [
  ['commit', /^\| Commit \| `?[0-9a-f]{40}`? \|/m],
  ['OS', /^\| OS \| [^|\n]+\|/m],
  ['architecture', /^\| Architecture \| [^|\n]+\|/m],
  ['client name and version', /^\| Client \| [^|\n]*\d+\.\d+\.\d+[^|\n]*\|/m],
  ['protocol version', /^\| Protocol version \| \d{4}-\d{2}-\d{2} \|/m],
  ['commands', /^## Commands\n[\s\S]*?```/m],
  ['results', /^## Results\n/m],
  ['misses and deviations', /^## Misses and deviations\n+(?!##)\S/m],
];
const categories: Array<[string, RegExp]> = [
  ['protocol conformance against a real client', /^\| E1 \| Protocol conformance against a real client \| (PASS|MISS|NOT_RUN) \|/m],
  ['denial evidence', /^\| E2 \| Denial evidence \| (PASS|MISS|NOT_RUN) \|/m],
  ['cancellation and disconnect', /^\| E3 \| Cancellation and disconnect \| (PASS|MISS|NOT_RUN) \|/m],
  ['limit evidence', /^\| E4 \| Limit evidence \| (PASS|MISS|NOT_RUN) \|/m],
  ['error-path evidence', /^\| E5 \| Error-path evidence \| (PASS|MISS|NOT_RUN) \|/m],
];

// What a receipt lacks, by name. Empty means it names everything.
function missing(receipt: string): string[] {
  return [...fields, ...categories].filter(([, pattern]) => !pattern.test(receipt)).map(([name]) => name);
}

test('the EC-04 contract still lists the five evidence categories this check encodes', () => {
  const outputs = contract.slice(contract.indexOf('## EC-04'));
  for (const phrase of ['protocol conformance against a real client', 'denial evidence', 'cancellation and disconnect evidence',
    'limit evidence', 'error-path evidence', 'Record misses as well as passes']) {
    assert.ok(outputs.includes(phrase), phrase);
  }
});

test('the example receipt names every evidence category and every field', () => {
  assert.deepEqual(missing(readFileSync(example, 'utf8')), []);
});

test('the example is a synthetic fixture: it sits in tests/fixtures, says so, and is not an acceptance claim', () => {
  const text = readFileSync(example, 'utf8');
  assert.match(text, /^# Example receipt/m);
  assert.match(text, /synthetic example/i);
  assert.match(text, /not an execution receipt/i);
  assert.doesNotMatch(text, /G2 is met|G2 met/i);
  assert.equal(existsSync(new URL('../docs/contracts/receipts/EC-04-acceptance-example.md', import.meta.url)), false);
  assert.deepEqual(readdirSync(new URL('../docs/contracts/receipts/', import.meta.url)).filter(name => /example/i.test(name)), []);
});

test('dropping any category, field or section from the example is detected', () => {
  const text = readFileSync(example, 'utf8');
  const lines = text.split('\n');
  for (const [name, pattern] of [...fields, ...categories]) {
    const kept = /^(commands|results|misses and deviations)$/.test(name)
      ? text.replace(/^## (Commands|Results|Misses and deviations)\n/gm, '## Other\n')
      : lines.filter(line => !pattern.test(line)).join('\n');
    assert.ok(missing(kept).includes(name), name);
  }
  assert.ok(missing(text.replace(/^## Misses and deviations\n[\s\S]*$/m, '## Misses and deviations\n')).includes('misses and deviations'));
});

test('a category without a status is not accepted', () => {
  const text = readFileSync(example, 'utf8').replace(/^(\| E3 \| [^|]+\| )(PASS|MISS|NOT_RUN)/m, '$1');
  assert.ok(missing(text).includes('cancellation and disconnect'));
});

test('a real EC-04 execution receipt, once written, names every category too', { skip: !existsSync(real) && 'written by the S8 run on main' }, () => {
  assert.deepEqual(missing(readFileSync(real, 'utf8')), []);
});

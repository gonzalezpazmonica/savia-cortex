import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// SC-012 is a public, PROPOSED spec for a page that would open a port. These tests pin what its text
// must say so that nobody reads more authority, or less risk, into it than it has.
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const spec = read('docs/specs/SC-012-phone-approval-page.md');
const threats = read('docs/contracts/threat-model-v0.md');

const block = (text: string, heading: string) => {
  const [marks] = heading.split(' ');
  const rest = text.split(`\n${heading}\n`)[1] ?? '';
  return rest.split(new RegExp(`\\n#{1,${marks.length}} `))[0];
};
const line = (text: string, needle: string) => text.split('\n').find((l) => l.includes(needle)) ?? '';
const criteria = () => block(spec, '## Acceptance criteria').split('\n').filter((l) => /^\d+\. /.test(l));

test('P2-1: the public spec describes no private project, and Reuse cites only public sources', () => {
  assert.doesNotMatch(spec, /private\s+(\w+\s+)?(project|repository|repo)\b/i);
  const rows = block(spec, '## Reuse').split('\n').filter((l) => l.startsWith('|')).slice(2);
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.match(row.split('|')[1], /public Savia repository|^\s*Cortex /, `source not known to be public: ${row.split('|')[1]}`);
  }
});

test('P2-2: approving the spec grants no execution; a port needs a cycle grant before S1', () => {
  const http = block(spec, '### The rule about HTTP');
  assert.doesNotMatch(http, /Approving it allows/);
  assert.match(http, /Approving it grants no execution/);
  assert.match(http, /EC-04/);
  assert.match(line(block(spec, '## Slices'), '| S1 |'), /Entry:[^|]*cycle (contract|grant)[^|]*EC-04/);
});

test('P2-3: what a copied cookie can still do is a declared residual risk', () => {
  const residual = block(threats, '## Phone page (SC-012, proposed)').split('**Residual risks, not mitigated:**')[1] ?? '';
  assert.match(line(residual, 'cookie'), /search and read/);
  assert.match(line(residual, 'cookie'), /propose/);
  assert.match(line(residual, 'cookie'), /8 hours/);
  assert.match(line(block(spec, '## The known gap: an assistant with a terminal'), 'copied cookie'), /search, read and propose/);
});

test('P2-4: the nonce is asked for at confirmation and an ended session does not lose the decision', () => {
  const session = block(spec, '### Session and requests');
  assert.match(session, /nonce is requested when the person confirms/);
  assert.match(session, /session has ended[^\n]*new one/);
  assert.ok(criteria().some((c) => /longer than 5 minutes/.test(c) && /15 minutes/.test(c)));
});

test('P2-5: the history survives an interrupted approval, and its size and retention are fixed', () => {
  const history = block(spec, '### Who decided, and from where');
  assert.match(history, /before the main database is written/);
  assert.match(history, /same transaction that sets the end state/);
  assert.match(history, /G15/);
  assert.match(history, /`uncertain`/);
  assert.match(history, /64 MiB/);
  assert.match(history, /last 1,000 decisions/);
  assert.ok(criteria().some((c) => /interrupted/.test(c) && /row/.test(c)));
});

test('P2-6: an expired identity behaves on the phone as SC-008 says, and nothing amends it', () => {
  const scope = line(spec, 'One principal and namespace');
  assert.match(scope, /ends it as `FAILED`/);
  assert.match(scope, /G4/);
  assert.match(scope, /does not amend SC-008/);
});

test('P2-7: the text limit of the page fits in the request body cap even fully escaped', () => {
  const limits = block(spec, '### Attempts and resources');
  const textKib = Number(/«Anotar algo»[^|]*\| (\d+) KiB/.exec(limits)?.[1]);
  const bodyKib = Number(/Request body and headers \| (\d+) KiB/.exec(limits)?.[1]);
  assert.ok(textKib > 0, 'no text limit declared for «Anotar algo»');
  // JSON writes a control character as six bytes (\u0001); the rest of the body needs room too.
  assert.equal(JSON.stringify('\u0001').length - 2, 6);
  assert.ok(textKib * 6 < bodyKib, `${textKib} KiB of text can exceed the ${bodyKib} KiB body cap`);
});

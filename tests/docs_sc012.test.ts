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

// Independent critique of SC-012: what the browser key proves, which origin the phone trusts, and
// whether what is shown is what is signed.
const residuals = () => block(threats, '## Phone page (SC-012, proposed)').split('**Residual risks, not mitigated:**')[1] ?? '';
const criterion = (n: number) => criteria().find((c) => c.startsWith(`${n}. `)) ?? '';

test('C1-a: the browser key is described as a key of a browser, not as a phone or a person', () => {
  const key = block(spec, '### What the key proves');
  assert.match(key, /not[^.]*hardware/);
  assert.match(key, /not[^.]*phone/);
  assert.match(key, /not[^.]*person/);
  assert.match(key, /`non-extractable`[^.]*does not/);
  assert.doesNotMatch(block(spec, '## The known gap: an assistant with a terminal'), /approving something other than what was shown/);
});

test('C1-b: WebAuthn is not offered as a way to separate from an assistant on the computer', () => {
  const key = block(spec, '### What the key proves');
  assert.match(key, /WebAuthn[^\n]*would not close[^\n]*assistant/);
  assert.match(line(block(spec, '## Decisions for the operator'), '| D4 |'), /DNS name/);
  assert.doesNotMatch(spec, /Only \(b\) would later allow/);
});

test('C2-a: one origin is configured, checked before listening, and S1 fails closed on a real phone', () => {
  const address = block(spec, '### The address');
  assert.match(address, /\*\*one origin\*\*/);
  const tls = block(spec, '### TLS');
  assert.match(tls, /covers the host of the origin/);
  assert.match(tls, /secure context/);
  assert.match(tls, /S1 does not pass/);
  assert.match(tls, /no real data/);
  assert.ok(criterion(17).includes('origin') && /expired/.test(criterion(17)) && /does not match/.test(criterion(17)));
});

test('C2-b: a local authority limited only to addresses is not presented as limited', () => {
  const d2 = line(block(spec, '## Decisions for the operator'), '| D2 |');
  assert.doesNotMatch(d2, /limited to private addresses/);
  assert.match(d2, /every domain name/);
  assert.match(line(block(threats, '## Phone page (SC-012, proposed)'), 'certificate authority key'), /name and address/);
});

test('C3-a: the screen is drawn from the one string that is hashed, and a test proves it', () => {
  const bound = block(spec, '### Bound to what was shown');
  assert.match(bound, /same string/);
  assert.match(bound, /never fetch(es|ed) it again/);
  assert.match(bound, /not part of the hash/);
  assert.match(criterion(16), /broken on purpose/);
  assert.match(criterion(16), /shows one text and signs another/);
});

test('C3-b: a page that lies is a declared residual risk, not something a criterion claims to stop', () => {
  assert.match(line(residuals(), 'show one text and sign another'), /server cannot detect/);
  assert.match(line(residuals(), 'convince'), /false proposal/);
});

test('C3-c: the observed session asks what will be saved, and 4 of 5 is not read as consent', () => {
  assert.match(criterion(13), /says aloud/);
  assert.match(criterion(13), /at least 4 of 5/);
  assert.match(criterion(13), /at most 3 minutes/);
  assert.match(criterion(13), /not security or consent/);
});

test('C4: an unlocked, watched or lost phone is a declared residual risk', () => {
  assert.match(line(residuals(), 'unlocked phone'), /computer/);
  assert.match(line(residuals(), 'watching'), /coerc/);
});

test('the VPN guide says what pairing does not protect, and that it is not option B of SC-008', () => {
  const guide = read('docs/guides/phone-vpn.md').replace(/\s+/g, ' ');
  const limits = guide.split('## Qué no protege')[1]?.split(' ## ')[0] ?? '';
  for (const said of [/mismo usuario/, /desbloqueado/, /copia de la sesión/, /no es la opción B de la decisión 2 de SC-008/i,
    /no abre tu memoria/]) assert.match(limits, said);
  assert.match(guide, /no pulses «continuar»/i);
  assert.match(guide, /no se ha probado en un móvil real/i);
  // What the built code does is not written up as more than the spec grants.
  assert.match(block(spec, '## The known gap: an assistant with a terminal'), /A paired phone does not close it/);
  assert.match(read('docs/contracts/receipts/SC-012-pairing-slice.md'), /cycle contract[\s\S]*not (been )?(written|granted)/);
});

test('the spec does not say assistants cannot propose yet once the MCP proposal tools exist', () => {
  const origin = line(spec, 'Where the proposal of scene 1 comes from');
  assert.match(read('src/mcp_propose.ts'), /cortex_propose_observe/);
  assert.doesNotMatch(origin, /is not on the default branch/);
  assert.match(origin, /slice S6/);
  assert.match(origin, /`--proposals`/);
  assert.match(block(spec, '## The known gap: an assistant with a terminal'), /assistants can already propose/);
});

// Review r1 of the pairing slice.
test('the spec does not say the acceptance command is missing once it exists', () => {
  assert.match(read('src/cli.ts'), /args\[0\] === 'proposals'/);
  assert.doesNotMatch(line(spec, '**Status:**'), /not yet on the default branch/);
});

test('the spec says the demo listens on loopback outside the tests too', () => {
  const address = block(spec, '### The address');
  assert.doesNotMatch(address, /\. Loopback is accepted only by the tests/);
  assert.match(address, /With `--dir`, loopback is accepted only by the tests/);
  assert.match(address, /without `--dir`[^.]*127\.0\.0\.1 only/);
});

test('the VPN guide does not take an allow rule as a closed port: the firewall state is checked', () => {
  const step = line(read('docs/guides/phone-vpn.md'), 'ufw allow');
  assert.match(step, /`sudo ufw status verbose`/);
  assert.match(step, /Status: active/);
  assert.match(step, /deny \(incoming\)/);
});

// A document that is still loading has no title yet: «not the first title» is not «it has finished».
test('the browser check waits once for what the foreign page concludes, not for its first title to be gone', () => {
  const script = read('scripts/phone_browser_check.ts');
  const waits = script.split('\n').filter((l) => /(for|while) \(.*document\.title/.test(l));
  assert.equal(waits.length, 1, waits.join('\n'));
  assert.doesNotMatch(waits[0], /[!=]== 'ajena'/);
  assert.match(waits[0], /!concluded\(/);
  assert.match(script, /const concluded = .*=== 'no pudo leer' \|\| .*startsWith\('leyó '\)/);
});

test('the address rule names the demo as the exception to loopback for tests only', () => {
  const address = block(spec, '### The address');
  assert.match(address, /that \[demo\]\(\.\.\/guides\/phone-demo\.md\), which uses invented data, is the only exception/);
  assert.equal(address.match(/loopback is accepted/gi)?.length, 1, 'said twice');
});

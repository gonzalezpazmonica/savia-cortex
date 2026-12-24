import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const report = read('docs/research/comparativa-memorias-20261224.md');
const roadmap = read('docs/plans/digital-brain.md');

/** The only line of `text` that contains `marker`; two matches would make the assertion ambiguous. */
function only(text: string, marker: string): string {
  const lines = text.split('\n').filter((l) => l.includes(marker));
  assert.equal(lines.length, 1, `exactly one line with: ${marker}`);
  return lines[0];
}

const cells = (row: string) => row.split('|').slice(1, -1).map((c) => c.trim());

test('bet C counts as met in the mechanism, in the report and in the roadmap (r1 P2-1)', () => {
  for (const [name, text] of [['report', report], ['roadmap', roadmap]] as const) {
    const row = cells(only(text, '| **C. «No lo sé, y por esto»**'));
    assert.match(row[1], /^\*\*(Ya la cumple alguien|Sí)/, `${name}: verdict`);
    assert.match(row[1], /mecanismo/, `${name}: only the mechanism`);
    assert.match(row[1], /Retract/, `${name}: who`);
    assert.match(row.at(-1)!, /umbral de apoyo configurable/, `${name}: what stays open`);
    assert.match(row.at(-1)!, /asistente/, `${name}: the effect stays open`);
  }
  const verdict = cells(only(report, '| **C. «No lo sé, y por esto»**'))[1];
  for (const outcome of ['STALE', 'UNKNOWN_NO_PATH', 'CONTESTED']) assert.ok(verdict.includes(outcome), outcome);
});

test('no bet counts for «Innovador» with its current wording (r1 P2-1)', () => {
  const line = only(report, '**Consecuencia para la medida «Innovador»**');
  assert.match(line, /ninguna de las tres contaría/);
  assert.doesNotMatch(line, /C es dudosa/);
  const summary = only(roadmap, '**Ninguna apuesta se sostiene como función exclusiva.**');
  assert.match(summary, /desmentidos en las tres/);
  assert.doesNotMatch(summary, /debilitados en C/);
});

test('persistent-memory meets bet A only in part, and Retract is credited with its two-root check (r1 P2-2)', () => {
  for (const [name, text] of [['report', report], ['roadmap', roadmap]] as const) {
    const verdict = cells(only(text, '| **A. Retirar de verdad**'))[1];
    const [met, partly] = verdict.split(';');
    assert.match(met, /Retract/, `${name}: met by Retract`);
    assert.doesNotMatch(met, /persistent-memory/, `${name}: not met by persistent-memory`);
    assert.match(partly, /persistent-memory.*en parte/, `${name}: persistent-memory in part`);
  }
  assert.match(cells(only(report, '| **A. Retirar de verdad**')).at(-1)!, /`CONFIRMED`.*dos raíces/);
});

test('the 47 measurement always carries its conflict of interest (r1 P2-3)', () => {
  assert.match(only(roadmap, 'Mem0 declara 94,4 en LongMemEval'), /47[^.]*competidor/);
  assert.match(only(report, '**Mem0 declara 94,4'), /47[^.]*competidor/);
});

test('the Zep figure names the newer one announced on the same page (r1 P2-4)', () => {
  assert.match(only(report, '| **Zep / Graphiti**, Graphiti'), /75,14.*80 %/);
});

test('the NeurIPS source is a workshop paper and the Claude deletion rule names both memories (r1 P2-5)', () => {
  const source = only(report, 'https://neurips.cc/virtual/2026/169570');
  assert.match(source, /taller/);
  assert.doesNotMatch(source, /estudio de NeurIPS/);
  const claude = cells(only(report, '| Claude | Sí'))[2];
  assert.match(claude, /memoria nueva/);
  assert.match(claude, /antigua.*sí salen/);
});

test('the roadmap says that the web consultation its other sections still ask for is done (r1 P2-6)', () => {
  const section2 = roadmap.split('## 2. ')[1].split('## 3. ')[0];
  assert.match(section2, /secciones 4 y 5 y la decisión 4.*ya está hecha/);
});

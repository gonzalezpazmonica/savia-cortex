// `cortex import` reads the memory through the public reads of the store since it stopped opening the database.
// Over 300 invented notes, what it proposes and what the yes writes are what the version before that change did:
// the digests below were taken by running that version (scripts/measure_import_compare.ts does both side by
// side; docs/measurements/2026-12-28-tanda-m.md). The `--confirm` value is left out: SC-010-A1 puts in it how
// many records are no longer current, which the earlier one did not.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { type Case, runCase } from '../scripts/measure_import_cases.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const EXPECTED: Record<Case, {plan: string; records: number; digest: string}> = {
  nuevas: {plan: 'Trozos a guardar: 12. Trozos a retirar: 0. Notas sin cambios: 300.',
    records: 332, digest: '6e340bbc81d5ad2f'},
  cambiadas: {plan: 'Trozos a guardar: 14. Trozos a retirar: 14. Notas sin cambios: 286.',
    records: 320, digest: '9f5bd9e5db0af11c'},
  renombradas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 0. Notas sin cambios: 287.',
    records: 320, digest: '583a46fda28ce6cb'},
  desaparecidas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 15. Notas sin cambios: 287.',
    records: 305, digest: '1e68686ef007af17'},
  retiradas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 0. Notas sin cambios: 293.',
    records: 313, digest: 'eb091bf2526b5035'},
};

for (const [name, expected] of Object.entries(EXPECTED) as Array<[Case, typeof EXPECTED[Case]]>) {
  test(`300 notes, ${name}: the same summary and the same memory as before the change of reads`, t => {
    const work = mkdtempSync(join(tmpdir(), 'cortex-compare-'));
    t.after(() => rmSync(work, {recursive: true, force: true}));
    const now = runCase(ROOT, work, name);
    // A record takes more of a copy since SC-006 annex A4 and SC-008 annex A5: in this case that moves the one figure
    // that the summary gives of its size. Everything else is what its digest was taken from.
    if (name === 'desaparecidas') assert.match(now.summary, /y unos 0,3 de 8,0 MiB/);
    const size = (out: string) => name === 'desaparecidas' ? out.replaceAll('y unos 0,3 de 8,0 MiB', 'y unos 0,2 de 8,0 MiB') : out;
    const [summary, saved, again] = [size(now.summary), size(now.saved), size(now.again)];
    const {after} = now;
    assert.ok(summary.split('\n').includes(expected.plan), summary);
    assert.equal(after.length, expected.records);
    assert.equal(createHash('sha256').update(JSON.stringify([summary, saved, after, again])).digest('hex').slice(0, 16),
      expected.digest, summary);
  });
}

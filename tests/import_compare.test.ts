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

// `since`: SC-025 annex A1 changed what the import does in these, by design: an edited piece is replaced and kept as history, a
// file that only moved is known the next time, and what is not taken is written in the registry. Their digests were taken by
// running the version that made that change, alone, before it was joined to anything else.
const EXPECTED: Record<Case, {plan: string; records: number; digest: string; since?: true}> = {
  nuevas: {plan: 'Trozos a guardar: 12. Trozos a retirar: 0. Notas sin cambios: 300.',
    records: 332, digest: '6e340bbc81d5ad2f'},
  cambiadas: {plan: 'Trozos a guardar: 14. Trozos a retirar: 0. Notas sin cambios: 286.',
    records: 320, digest: 'c895d7cf9e56a0b9', since: true},
  renombradas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 0. Notas sin cambios: 287.',
    records: 320, digest: '556a57b64d62bb80', since: true},
  desaparecidas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 15. Notas sin cambios: 287.',
    records: 305, digest: '1e68686ef007af17'},
  retiradas: {plan: 'Trozos a guardar: 0. Trozos a retirar: 0. Notas sin cambios: 293.',
    records: 313, digest: 'c7eac14a43c76727', since: true},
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
    // In the others it only adds two lines, of what was read and what was known by its hash: each summary has both, and once.
    const known = (out: string) => {
      if (expected.since) return out;
      const left = out.split('\n').filter(line => !/^Ficheros troceados: \d+\. Sin cambios por su huella: \d+\.$/.test(line) &&
        !/^Recibidos: \d+\. Rechazados: 0\. Sin poder leer: 0\. A medias: 0\.$/.test(line));
      assert.equal(out.split('\n').length - left.length, 2, out);
      return left.join('\n');
    };
    const [summary, saved, again] = [now.summary, now.saved, now.again].map(out => size(known(out)));
    const {after} = now;
    assert.ok(summary.split('\n').includes(expected.plan), summary);
    assert.equal(after.length, expected.records);
    assert.equal(createHash('sha256').update(JSON.stringify([summary, saved, after, again])).digest('hex').slice(0, 16),
      expected.digest, summary);
  });
}

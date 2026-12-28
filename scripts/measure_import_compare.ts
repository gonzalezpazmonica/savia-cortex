// Compares `cortex import` of this copy with that of another one, case by case, over the 300 invented notes.
//   git archive <ref> src package.json | tar -x -C <old>
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_import_compare.ts <old> <workdir>
// Prints one line per case and part, and exits 1 on any difference. The last line of each case says whether
// the two `--confirm` values differ, which is not part of the plan.
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CASES, runCase } from './measure_import_cases.ts';

const [old, workdir] = process.argv.slice(2);
if (!old || !workdir) {
  process.stderr.write('Usage: measure_import_compare.ts <other-copy> <workdir>\n');
  process.exit(2);
}
const here = fileURLToPath(new URL('..', import.meta.url));
for (const name of CASES) {
  const before = runCase(resolve(old), join(resolve(workdir), `old-${name}`), name);
  const after = runCase(here, join(resolve(workdir), `new-${name}`), name);
  for (const part of ['summary', 'saved', 'after', 'again'] as const) {
    const a = [before[part]].flat().join('\n').split('\n'), b = [after[part]].flat().join('\n').split('\n');
    const only = (from: string[], other: string[]) => from.filter(line => !other.includes(line));
    const same = a.join('\n') === b.join('\n');
    console.log(`${name} ${part}: ${same ? 'igual' : 'DISTINTO'} (${a.length} y ${b.length} líneas)`);
    if (!same) {
      process.exitCode = 1;
      for (const line of only(a, b)) console.log(`  - ${line}`);
      for (const line of only(b, a)) console.log(`  + ${line}`);
    }
  }
  console.log(`${name} --confirm: ${before.confirm ?? '(ninguno)'} antes, ${after.confirm ?? '(ninguno)'} ahora`);
  console.log(after.summary.split('\n').filter(line => /^(Trozos a|Notas que|Cambia|Cambiadas|Desaparecidas|No vuelven|Sin guardar|AVISO)/
    .test(line)).map(line => `  ${line}`).join('\n'));
}

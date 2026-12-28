// `cortex import` with 300 invented notes: time of the summary (this copy against another, alternating), size
// and margin of the result, and how many of 20 questions find their note among the first five. Usage:
//   node --disable-warning=ExperimentalWarning --experimental-strip-types \
//     scripts/measure_import.ts <other-copy> <workdir>
import { statSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { corpus, TARGETS, write } from './measure_corpus.ts';
import { mutate, setup } from './measure_import_cases.ts';

const [old, workdir] = process.argv.slice(2);
if (!old || !workdir) {
  process.stderr.write('Usage: measure_import.ts <other-copy> <workdir>\n');
  process.exit(2);
}
const here = fileURLToPath(new URL('..', import.meta.url));
const work = resolve(workdir);
const sides = [['antes', resolve(old)], ['ahora', here]] as const;

// The three summaries: into an empty memory, over the same notes, and over notes with changes and withdrawals.
const spaces = sides.map(([side, root]) => {
  const fill = (name: string) => {
    const ws = setup(root, join(work, `${side}-${name}`));
    for (const [file, content] of corpus()) write(ws.folder, file, content);
    return ws;
  };
  const empty = fill('vacia'), same = fill('igual'), changed = fill('cambios');
  same.save();
  changed.save();
  for (const name of ['retiradas', 'cambiadas', 'desaparecidas', 'nuevas'] as const) mutate(changed, name);
  return {side, empty, same, changed};
});

for (const [name, key] of [['memoria vacía', 'empty'], ['sin cambios', 'same'], ['con cambios y retiradas', 'changed']] as const) {
  const times: Record<string, number[]> = {antes: [], ahora: []};
  for (let run = 1; run <= 3; run++) {
    for (const space of spaces) {
      const load = loadavg().map(value => value.toFixed(1)).join(' ');
      const start = process.hrtime.bigint();
      space[key].preview();
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      times[space.side]!.push(seconds);
      console.log(`${name}, ${space.side}, run ${run}: ${seconds.toFixed(2)} s, load ${load}`);
    }
  }
  const median = (values: number[]) => [...values].sort((a, b) => a - b)[1]!;
  const before = median(times.antes!), now = median(times.ahora!);
  console.log(`${name}: median ${before.toFixed(2)} s antes, ${now.toFixed(2)} s ahora (${((now / before - 1) * 100).toFixed(0)} %)`);
}

const ws = spaces[1]!.same;
const count = ws.preview().split('\n').find(line => line.startsWith('Copia de seguridad'));
const exported = Buffer.byteLength(ws.cortex(['export', ws.scope, ws.database], '{}'));
console.log(`database ${statSync(ws.database).size} bytes, export reply ${exported} bytes`);
console.log(count);

let found = 0, searched = 0;
for (const {question, file} of TARGETS) {
  const ranks = ['find', 'search'].map(command => {
    const {hits} = JSON.parse(ws.cortex([command, ws.scope, ws.database], JSON.stringify({query: question, limit: 5}))) as
      {hits: Array<{source_ref: string}>};
    return hits.findIndex(hit => hit.source_ref === `md:notas/${file}`) + 1;
  });
  if (ranks[0]) found++;
  if (ranks[1]) searched++;
  console.log(`${question} | ${file} | find ${ranks[0] || '-'} | search ${ranks[1] || '-'}`);
}
console.log(`find: ${found}/20, search: ${searched}/20`);

// The import cases over the 300 invented notes, run with the CLI of any copy of the repository, so that two
// versions of `cortex import` can be compared: what the summary says and what the yes writes.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { corpus, note, write } from './measure_corpus.ts';

const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
export const CASES = ['nuevas', 'cambiadas', 'renombradas', 'desaparecidas', 'retiradas'] as const;
export type Case = typeof CASES[number];

export function setup(root: string, work: string) {
  const folder = join(work, 'notas');
  mkdirSync(folder, {recursive: true});
  const scope = join(work, 'scope.json');
  writeFileSync(scope, JSON.stringify({principal: 'fixture', namespace: 'measure'}));
  const database = join(work, 'store.sqlite');
  const env = {...process.env, CORTEX_STATE_DIR: join(work, 'state')};
  function cortex(args: string[], input = ''): string {
    const run = spawnSync(process.execPath, [...FLAGS, join(root, 'src/cli.ts'), ...args],
      {encoding: 'utf8', input, env, maxBuffer: 1 << 26, timeout: 600_000});
    if (run.status !== 0) throw new Error(`cortex ${args[0]} failed (${run.status}): ${run.stderr}`);
    return run.stdout;
  }
  const preview = () => cortex(['import', folder, scope, database, '--all']);
  const confirmOf = (summary: string) => /--confirm ([0-9a-f]{16})/.exec(summary)?.[1];
  // Previews and, when something is proposed, says yes to exactly that.
  function save() {
    const summary = preview();
    const confirm = confirmOf(summary);
    const saved = confirm ? cortex(['import', folder, scope, database, '--all', '--confirm', confirm]) : '';
    return {summary, confirm, saved};
  }
  return {folder, scope, database, cortex, preview, confirmOf, save};
}
export type Workspace = ReturnType<typeof setup>;

const idOf = (ws: Workspace, file: string) => {
  const db = new DatabaseSync(ws.database, {readOnly: true});
  try {
    return String(db.prepare('SELECT id FROM records WHERE source_ref=? ORDER BY rowid').get(`md:notas/${file}`)!.id);
  } finally {
    db.close();
  }
};
const revoke = (ws: Workspace, file: string) => ws.cortex(['revoke', ws.scope, ws.database], JSON.stringify(
  {record_id: idOf(ws, file), expected_version: 1, reason: 'invented', idempotency_key: `person:${file}`}));

// The invented notes that each case touches.
const varios = (from: number, count: number) =>
  Array.from({length: count}, (_, i) => `varios/${String(from + i).padStart(3, '0')}.md`);

export function mutate(ws: Workspace, name: Case): void {
  const files = corpus();
  if (name === 'nuevas') {
    for (let i = 0; i < 12; i++) write(ws.folder, `nuevas/${i}.md`, note(`Nota nueva ${i}`, `Texto inventado nuevo ${i}.`));
  } else if (name === 'cambiadas') {
    for (const file of [...varios(0, 12), 'casa/caldera.md']) write(ws.folder, file, `${files.get(file)}\nAñadido después.\n`);
    write(ws.folder, 'diario/caldera-0.md', files.get('diario/caldera-0.md')!.replace('Entrada 0-1-0.', 'Entrada corregida.'));
  } else if (name === 'renombradas') {
    for (const file of [...varios(20, 12), 'diario/trastero-1.md']) {
      rmSync(join(ws.folder, file));
      write(ws.folder, `movidas/${file.replace('/', '-')}`, files.get(file)!);
    }
  } else if (name === 'desaparecidas') {
    for (const file of [...varios(40, 12), 'diario/coche-2.md']) rmSync(join(ws.folder, file));
  } else {
    // What the person withdraws: left as it is, renamed, and retitled (which holds its file).
    for (const file of [...varios(60, 6), 'diario/seguro-3.md']) revoke(ws, file);
    rmSync(join(ws.folder, varios(61, 1)[0]!));
    write(ws.folder, 'movidas/retirada.md', files.get(varios(61, 1)[0]!)!);
    write(ws.folder, varios(62, 1)[0]!, files.get(varios(62, 1)[0]!)!.replace('# ', '# Otra vez: '));
    write(ws.folder, 'diario/seguro-3.md', files.get('diario/seguro-3.md')!.replace('# ', '# Nuevo '));
  }
}

// What the memory holds, without identifiers or dates: each record, and whether it is still current.
export function contents(ws: Workspace): string[] {
  const db = new DatabaseSync(ws.database, {readOnly: true});
  try {
    const retired = new Set(db.prepare("SELECT json_extract(response,'$.record_id') AS id FROM receipts WHERE operation='revoke'")
      .all().map(row => String(row.id)));
    return db.prepare('SELECT id, source_ref, text FROM records WHERE version=1').all()
      .map(row => JSON.stringify([row.source_ref, retired.has(String(row.id)) ? 'retirado' : 'vigente', row.text])).sort();
  } finally {
    db.close();
  }
}

export type Result = {summary: string; confirm: string | undefined; saved: string; after: string[]; again: string};

// One case, from an empty memory: import the 300 notes, change the folder, look, say yes, look again.
export function runCase(root: string, work: string, name: Case): Result {
  const ws = setup(root, work);
  for (const [file, content] of corpus()) write(ws.folder, file, content);
  ws.save();
  mutate(ws, name);
  const {summary, confirm, saved} = ws.save();
  // The folder, the confirm value and the watermark differ between any two runs: taken out before comparing.
  const stable = (text: string) => text.replaceAll(ws.folder, '<carpeta>')
    .replace(/--confirm [0-9a-f]{16}/g, '--confirm <valor>')
    .replace(/(Marca de agua[^:]*): .*/g, '$1: <marca>');
  return {summary: stable(summary), confirm, saved: stable(saved), after: contents(ws), again: stable(ws.preview())};
}

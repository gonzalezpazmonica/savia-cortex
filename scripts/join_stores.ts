// Joins one Cortex database into another (guide: docs/guides/join-stores.md, SC-006 annex A6).
//
//   join_stores.ts summary --to <scope.json> <database> <state-dir> --from <scope.json> <database> <state-dir>
//                          [--answers <file.json>] [--json] [--with-text]
//   join_stores.ts apply   the same, and --confirm <fingerprint> --backup <directory>
//
// `summary` opens both databases to read only. `apply` copies the destination first, writes only if both are still as
// the confirmed summary says, and never writes to the source. No network.
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync } from 'node:fs';
import { join } from 'node:path';
import { canJoin, JOIN_NOT_YET, type JoinAnswers, type JoinPlan, NOT_JOINED } from '../src/bundle.ts';
import { ask, type Asked, difference, keyOf, notCompared, report } from '../src/control.ts';
import { isExpired, loadIdentity } from '../src/identity.ts';
import { withStateDir } from '../src/marks.ts';
import { lockPathFor } from '../src/restore_lock.ts';
import { CortexError, object, Store } from '../src/store.ts';

const PARTIAL = '.partial-before-join-';
const USAGE = `Usage: join_stores.ts summary --to <scope.json> <database> <state-dir> --from <scope.json> <database> <state-dir>
         [--answers <file.json>] [--json] [--with-text]
       join_stores.ts apply (the same) --confirm <fingerprint> --backup <directory>
`;

type Scope = {principal: string; namespace: string};
type Place = {role: 'destination' | 'source'; scope: Scope; database: string; state: string};
type Options = {command: 'summary' | 'apply'; to: string[]; from: string[]; answers?: string; confirm?: string; backup?: string;
  json: boolean; text: boolean};

function parse(args: string[]): Options | undefined {
  const [command, ...rest] = args;
  if (command !== 'summary' && command !== 'apply') return undefined;
  const found = new Map<string, string[]>();
  const sizes: Record<string, number> = {'--to': 3, '--from': 3, '--answers': 1, '--json': 0, '--with-text': 0,
    ...(command === 'apply' && {'--confirm': 1, '--backup': 1})};
  while (rest.length > 0) {
    const name = rest.shift()!;
    const size = Object.hasOwn(sizes, name) ? sizes[name] : undefined;
    if (size === undefined || found.has(name) || rest.length < size) return undefined;
    found.set(name, rest.splice(0, size));
  }
  const [to, from] = [found.get('--to'), found.get('--from')];
  if (!to || !from || (command === 'apply' && !(found.has('--confirm') && found.has('--backup')))) return undefined;
  return {command, to, from, answers: found.get('--answers')?.[0], confirm: found.get('--confirm')?.[0],
    backup: found.get('--backup')?.[0], json: found.has('--json'), text: found.has('--with-text')};
}

function place(role: Place['role'], [scope, database, state]: string[]): Place {
  const identity = loadIdentity(scope);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED', `the identity of the ${role}`);
  // Opening a database that is not there would create it, and one without its ledger does not say what was withdrawn.
  for (const [file, what] of [[database, 'database'], [database + '.withdrawn', 'withdrawal ledger (<database>.withdrawn)']]) {
    if (!statSync(file, {throwIfNoEntry: false})?.isFile()) {
      throw new CortexError('UNAVAILABLE', `JOIN_FILE_MISSING: the ${what} of the ${role} is not there. Nothing was joined`);
    }
  }
  return {role, scope: identity.scope, database, state};
}

// Runs with the state directory of one of the two, and says which one an error is about.
function at<T>({role, state}: Place, use: () => T): T {
  try {
    return withStateDir(state, use);
  } catch (error) {
    if (!(error instanceof CortexError) || error instanceof PlacedError) throw error;
    const key = /^(WITHDRAWAL_KEY_\w+):/.exec(error.detail ?? '');
    // The advice of the other commands, to skip the check, does not exist here.
    throw new PlacedError(error.code, role, key ? `${key[1]}: withdrawal.key in the state directory of the ${role} is missing, ` +
      'cannot be used or did not make some marks of its ledger. Without it a withdrawn text cannot be recognised, so nothing ' +
      'was joined. Put back the key file of that database (owner only, chmod 600), or name the right directory' : error.detail, error);
  }
}

class PlacedError extends CortexError {
  readonly database: string;
  constructor(code: string, database: string, detail?: string, cause?: unknown) {
    super(code, detail, cause);
    this.database = database;
  }
}

function using<T>(place: Place, readOnly: boolean, use: (store: Store) => T): T {
  // A read-only open removes the lock of a restore that died, and the source is not touched at all.
  if (place.role === 'source' && existsSync(lockPathFor(place.database)!)) {
    throw new CortexError('RESTORE_IN_PROGRESS', 'the source has a restore lock. Nothing was joined. If no restore is ' +
      'running there, any other Cortex command on it clears the lock');
  }
  const store = at(place, () => new Store(place.database, readOnly));
  try { return use(store); } finally { store.close(); }
}

const planned = (to: Place, from: Place, answers: JoinAnswers): JoinPlan =>
  using(from, true, source => using(to, true, target => at(from, () => source.joining(from.scope, side =>
    at(to, () => target.joinPlan(to.scope, side, answers))))));

function sync(path: string) {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// A copy of the database file and its ledger, whole or without its name. The caller compares it with the database.
async function backUp({database, state}: Place, directory: string): Promise<string> {
  for (const name of readdirSync(directory).filter(name => name.startsWith(PARTIAL))) {
    rmSync(join(directory, name), {recursive: true, force: true});
  }
  const partial = mkdtempSync(join(directory, PARTIAL));
  try {
    const store = withStateDir(state, () => new Store(database, true));
    try { await store.copyTo(join(partial, 'cortex.sqlite')); } finally { store.close(); }
    copyFileSync(database + '.withdrawn', join(partial, 'cortex.sqlite.withdrawn'));
    for (const name of ['cortex.sqlite', 'cortex.sqlite.withdrawn', '.']) sync(join(partial, name));
    const done = join(directory, `before-join-${new Date().toISOString().replace(/[-:.]/g, '')}`);
    renameSync(partial, done);
    sync(directory);
    return done;
  } finally {
    rmSync(partial, {recursive: true, force: true});
  }
}

// What a note says is shown quoted and without anything that a terminal would obey.
const quoted = (value: unknown) => JSON.stringify(value).replace(/[\p{C}\u2028\u2029]/gu, mark => `\\u{${mark.codePointAt(0)!.toString(16)}}`);

const QUESTIONS = {
  same_id_other_text: 'el mismo identificador tiene otro texto en cada base',
  withdrawn_in_source: 'el destino conserva una nota que el origen retiró',
  withdrawn_and_saved_again: 'el origen retiró este texto y lo volvió a guardar',
  replaced_in_source: 'vigente en el destino y sustituida en el origen',
  other_fields: 'mismo texto con otros campos o fechas (manda el destino salvo que digas «source»)',
} as const;

const NAMES: Record<keyof typeof NOT_JOINED, string> = {set_aside: 'notas apartadas', unions: 'uniones hechas con frases', criteria: 'criterios',
  conditions: 'condiciones entre notas', sources: 'fuentes registradas', agenda: 'intenciones de la agenda', inquiries: 'expedientes de investigación', names: 'cosas con nombre',
  reviews: 'notas con fecha de repaso', validity: 'notas con ámbito o uso permitido'};

function view(summary: JoinPlan['summary'], texts?: Record<string, unknown>): string {
  const {left_out: out, not_joined: not} = summary;
  const lines = [
    `Notas vigentes en el origen: ${summary.source.current}`,
    `  entran: ${summary.enter.length}, con ${summary.enter_old_versions.length} versiones antiguas`,
    `  ya estaban: ${summary.already.length}${summary.already_replaced.length ? ` (${summary.already_replaced.length} ya sustituidas en el destino)` : ''}`,
    `  no entran por estar retiradas: ${out.withdrawn_text_or_id.length}, y ${out.old_versions.length} versiones antiguas`,
    ...out.withdrawn_text_or_id.map(id => `    ${quoted(id)}`),
    ...(out.by_choice.length ? [`  no entran porque así lo elegiste: ${out.by_choice.length}`] : []),
    ...(out.corrected_since.length ? [`  no entran porque el destino las corrigió después: ${out.corrected_since.length}`,
      ...out.corrected_since.map(id => `    ${quoted(id)}`)] : []),
    `Retiradas en el origen, que el destino recordará: ${out.withdrawn_in_source.length}`,
    `Parecidas (entran como notas distintas): ${summary.similar.length}`,
    ...summary.similar.map(({record_id, like, like_withdrawn}) => `  ${quoted(record_id)}${like.length ? ` se parece a ${like.map(quoted).join(', ')}` : ''}` +
      (like_withdrawn ? ' — sin sus etiquetas, su texto es el de una retirada' : '')),
    ...(summary.control_questions ? [`Preguntas de control que entran: ${summary.control_questions}`] : []),
    ...(summary.control_questions_left_out ? [`Preguntas de control del origen que no entran: ${summary.control_questions_left_out.length}`,
      ...summary.control_questions_left_out.map(({id, why, kept}) => why === 'says_withdrawn' ?
        `  ${quoted(id)}: su texto dice algo que se retiró` :
        `  ${quoted(id)}: el destino pregunta lo mismo (${quoted(kept)}) esperando otras notas, y se queda la suya`)] : []),
    ...(summary.old_in_destination.length ? [`Entran con un texto que el destino ya sustituyó: ${summary.old_in_destination.length}`,
      ...summary.old_in_destination.map(({record_id, replaced}) => `  ${quoted(record_id)} dice lo que decía ${replaced.map(quoted).join(', ')}`)] : []),
    ...(summary.not_replaced.length ? [`No se sustituyen, porque su sustituta se iría con ellas: ${summary.not_replaced.length}`,
      ...summary.not_replaced.map(id => `  ${quoted(id)}`)] : []),
    ...(summary.answers_not_needed.length ? [`Respuestas que ya no hacen falta por otra respuesta tuya: ${summary.answers_not_needed.map(quoted).join(', ')}`] : []),
    ...(summary.finish_withdrawals.length ? [`Retiradas a medias que se terminan: ${summary.finish_withdrawals.length}`] : []),
    `Tienes que elegir: ${summary.needs_choice}. Diferencias que resuelve el destino o tú: ${summary.choices.length - summary.needs_choice}`,
    ...summary.choices.flatMap(choice => [
      `  ${choice.choice}: ${QUESTIONS[choice.kind]}`,
      ...(choice.source_id === null ? [] : [`    origen:  ${quoted(choice.source_id)}${texts ? ` ${quoted(texts[`source ${choice.source_id}`] ?? null)}` : ''}`]),
      ...(choice.destination_id === null ? [] : [`    destino: ${quoted(choice.destination_id)}${texts ? ` ${quoted(texts[`destination ${choice.destination_id}`] ?? null)}` : ''}`]),
      ...Object.entries(choice.fields ?? {}).map(([name, {source, destination}]) => `    ${name}: origen ${quoted(source)}, destino ${quoted(destination)}`),
      ...(choice.known_in_destination ? ['    el destino también lo recuerda como retirado, por una unión anterior'] : []),
      ...(choice.also_withdraws ? [`    retirarla o sustituirla se lleva también ${choice.also_withdraws} notas del destino`] : []),
      `    opciones: ${choice.options.join(' | ')}; respuesta: ${choice.answer ?? 'falta'}`,
    ]),
    `No se juntan: ${not.claims} conclusiones, ${not.notes_of_other_namespaces} notas de otros espacios del origen, ` +
      `${not.old_versions_without_replacement.length} versiones antiguas sin enlace, ${not.old_texts_missing_in_destination.length} textos antiguos de notas que el destino ya tiene sin texto`,
    ...(not.withdrawn_without_mark ? [`AVISO: ${not.withdrawn_without_mark} retiradas del origen no tienen marca: se reconocen por identificador, no por texto`] : []),
    ...(summary.destination_after > summary.export_limit ? [`AVISO: el destino tendría ${summary.destination_after} notas y «export» admite ${summary.export_limit}`] : []),
    ...(canJoin(summary) ? [summary.changes === 0 && summary.needs_choice === 0 ? 'No hay nada que juntar.' : `Huella de este resumen: ${summary.fingerprint}`] :
      ['No se puede juntar todavía. Hay cosas que esta orden no sabe llevar y que se perderían:',
        ...Object.entries(summary.cannot_join_yet.source).map(([name, n]) => `  en el origen, ${NAMES[name as keyof typeof NOT_JOINED]}: ${n}`),
        ...(summary.cannot_join_yet.destination.length ? ['  en el destino, notas que ya están y no se usan, o que dejarían de usarse al juntar (apartadas, de la agenda o con una condición que no se cumple):',
          ...summary.cannot_join_yet.destination.map(id => `    ${quoted(id)}`)] : []),
        'No se ha escrito nada. Sigue usando las dos memorias por separado.']),
  ];
  return lines.join('\n') + '\n';
}

// The texts of the notes a person has to compare, only when asked for by name.
function textsOf(to: Place, from: Place, summary: JoinPlan['summary']): Record<string, unknown> {
  const read = (place: Place, name: 'source_id' | 'destination_id') => using(place, true, store => at(place, () => store.joining(place.scope, side => {
    const wanted = new Set(summary.choices.map(choice => choice[name]));
    return side.notes.filter(note => wanted.has(note.id)).map(note => [`${place.role} ${note.id}`, note.text]);
  })));
  return Object.fromEntries([...read(from, 'source_id'), ...read(to, 'destination_id')]);
}

async function main() {
  process.umask(0o077);
  const options = parse(process.argv.slice(2));
  if (!options) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const to = place('destination', options.to);
  const from = place('source', options.from);
  const [a, b] = [to, from].map(({database}) => statSync(database, {bigint: true}));
  if (a.dev === b.dev && a.ino === b.ino) throw new CortexError('INVALID_INPUT', 'JOIN_SAME_DATABASE: the source and the destination are the same file');
  const answers = options.answers === undefined ? {} : object(JSON.parse(readFileSync(options.answers, 'utf8'))) as JoinAnswers;
  const {summary} = planned(to, from, answers);
  const show = (result: Record<string, unknown>, text: string) =>
    process.stdout.write(options.json ? JSON.stringify(result) + '\n' : text);
  if (options.command === 'summary') {
    const texts = options.text ? textsOf(to, from, summary) : undefined;
    return show({...summary, ...(texts && {texts})}, view(summary, texts));
  }
  if (!canJoin(summary)) throw new CortexError('JOIN_NOT_YET', JOIN_NOT_YET);
  // The copy is of the database as it was confirmed, so what is not confirmed does not even get one.
  if (summary.changes === 0 && summary.needs_choice === 0) return show({joined: false, ...summary}, 'No hay nada que juntar. No se ha escrito nada.\n');
  if (summary.fingerprint !== options.confirm) {
    throw new CortexError('JOIN_CHANGED', 'one of the two databases, or an answer, is not as it was in the summary that was ' +
      'confirmed. Nothing was joined. Ask for the summary again and confirm the new one');
  }
  if (summary.needs_choice > 0) throw new CortexError('JOIN_NEEDS_CHOICE', 'some notes need a person to choose. Nothing was joined. The summary names them');
  const copy = await backUp(to, options.backup!);
  // SC-035: the control questions of both, asked before, and those of the destination after.
  const asked = (place: Place) => using(place, true, store => at(place, () => ask(store, place.scope)));
  let before: Asked[] | undefined;
  let carried = false;
  try {
    const [mine, theirs] = [asked(to), asked(from)];
    const own = new Set(mine.map(({question}) => keyOf(question)));
    before = [...mine, ...theirs.filter(({question}) => !own.has(keyOf(question)))];
    carried = before.length > 0;
  } catch { carried = true; }
  // The source is held as it is read until the destination has it.
  let done: JoinPlan['summary'];
  try {
    done = using(from, true, source => using(to, false, target => at(from, () => source.joining(from.scope, side => at(to, () => {
      const joined = target.join(to.scope, side, answers, options.confirm!, join(copy, 'cortex.sqlite'));
      for (const warning of target.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      if (target.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
      return joined;
    })))));
  } catch (error) {
    if (carried) report(notCompared('join'));
    throw error;
  }
  show({joined: true, backup: copy, ...done}, `Juntadas: entran ${done.enter.length} notas y ${done.enter_old_versions.length} versiones antiguas; ` +
    `${done.already.length} ya estaban.\nCopia del destino de antes de juntar: ${copy}\n`);
  if (!carried) return;
  const left = done.control_questions_left_out && {left_out: done.control_questions_left_out};
  try {
    if (before) return report({...difference('join', before, asked(to)), ...left});
  } catch { /* said below */ }
  report({...notCompared('join'), ...left});
}

main().catch(error => {
  const code = error instanceof CortexError ? error.code :
    error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
  // A message of the system may name a path and never a text of a note; one of JSON may quote the answers file.
  const detail = error instanceof CortexError ? error.detail : (error as NodeJS.ErrnoException).syscall ? String(error.message) : undefined;
  process.stderr.write(JSON.stringify({error: code, ...(detail && {detail}), ...(error instanceof PlacedError && {database: error.database})}) + '\n');
  process.exitCode = 1;
});

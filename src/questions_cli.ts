// `cortex preguntas`, SC-033: what was asked and not known, for the person: see it, delete it, stop noting it, and
// open a proposal with the answer they write. Cortex writes no answer.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { SKIP_ADVICE } from './ledger.ts';
import { defaultLocation } from './location.ts';
import { ProposalStore } from './proposal_store.ts';
import { visible } from './proposal_view.ts';
import { forget, MAX_QUESTION_BYTES, MAX_QUESTIONS, recording, setRecording, unanswered } from './questions.ts';
import { type Dict, labelsFrom, object, type Scope } from './schema.ts';
import { Store } from './store.ts';

export const PREGUNTAS_USAGE = `Usage: cortex preguntas <scope.json> <database> [--json]
       cortex preguntas <scope.json> <database> borrar <id>|--todas
       cortex preguntas <scope.json> <database> proponer <id> [<proposal-store>] < {"text": "…", "kind": "…", "project": "…"}
       cortex preguntas apagar|encender
`;
// The longest note, with room for every byte of it escaped.
const MAX_INPUT_BYTES = 6 * 65536 + 1024;

async function readInput(): Promise<Dict> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_INPUT_BYTES) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(bytes);
  }
  return object(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))));
}

const times = (n: number) => n === 1 ? '1 vez' : `${n} veces`;

function describe({questions, dropped}: ReturnType<typeof unanswered>): string {
  return [
    ...(recording() ? [] : ['Ahora no se apunta ninguna pregunta. Para volver a apuntar: cortex preguntas encender']),
    ...(questions.length === 0 ? ['No hay ninguna pregunta sin respuesta.'] :
      ['Preguntas sin respuesta, de más a menos repetida. Lo que va detrás de «│» es lo que se preguntó.']),
    ...questions.flatMap(one => [`- ${times(one.times)}, id ${one.id}, primera ${one.first_asked.slice(0, 10)}, última ${one.last_asked.slice(0, 10)}`,
      `  │ ${visible(one.question, true).shown}`]),
    ...(dropped === 0 ? [] : [`${dropped === 1 ? 'Se ha ido 1 pregunta' : `Se han ido ${dropped} preguntas`} de las más viejas y menos ` +
      `repetidas para no pasar del tope (${MAX_QUESTIONS} preguntas, ${MAX_QUESTION_BYTES / 1024} KiB).`]),
  ].join('\n') + '\n';
}

// A proposal like any other: it waits for a yes, and nothing of the question goes into it.
async function propose(scope: Scope, database: string, id: string, store: Store, path: string | undefined) {
  if (!unanswered(store, scope, database).questions.some(one => one.id === id)) throw new CortexError('NOT_FOUND');
  const input = await readInput();
  if (Object.keys(input).some(key => !['text', 'kind', 'project'].includes(key))) throw new CortexError('INVALID_INPUT');
  const queue = path ?? (database === defaultLocation().database.path ? defaultLocation().proposals.path : undefined);
  if (!queue) throw new CortexError('INVALID_INPUT', 'name the proposal store');
  const proposals = new ProposalStore(queue, {mainPath: database});
  try {
    const receipt = proposals.create(scope, 'observe', {text: input.text, ...labelsFrom(input), expected_version: 0,
      // A source of its own: `find` counts together the notes that share one.
      provenance: {source_ref: `answer:${randomUUID()}`, observed_at: new Date().toISOString()}, idempotency_key: randomUUID()});
    process.stdout.write(JSON.stringify(receipt) + '\n');
    process.stderr.write('Nada se ha guardado: la propuesta espera tu sí (cortex proposals show). La pregunta sale de la lista ' +
      'cuando una nota aceptada la contesta con sus palabras.\n');
  } finally {
    proposals.close();
  }
}

export async function preguntasCommand(argv: string[]) {
  const usage = () => {
    process.stderr.write(PREGUNTAS_USAGE);
    process.exitCode = 2;
  };
  if (argv.length === 1 && (argv[0] === 'apagar' || argv[0] === 'encender')) {
    setRecording(argv[0] === 'encender');
    process.stdout.write(JSON.stringify({schema_version: 1, recording: recording()}) + '\n');
    return;
  }
  const [scopePath, database, verb, id, queue, ...rest] = argv;
  const fits = verb === undefined || (verb === '--json' && id === undefined) || (verb === 'borrar' && id !== undefined && queue === undefined) ||
    (verb === 'proponer' && id !== undefined && rest.length === 0);
  if (!scopePath || !database || scopePath.startsWith('--') || database.startsWith('--') || !fits) return usage();
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  if (verb === 'borrar') {
    const deleted = forget(database, scope.namespace, id === '--todas' ? undefined : id);
    if (deleted === 0 && id !== '--todas') throw new CortexError('NOT_FOUND');
    process.stdout.write(JSON.stringify({schema_version: 1, deleted, ...(deleted === null && {damaged_file_removed: true})}) + '\n');
    return;
  }
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const store = new Store(database, true);
  try {
    if (verb === 'proponer') return await propose(scope, database, id!, store, queue);
    const listed = unanswered(store, scope, database, {erase: true});
    process.stdout.write(verb === '--json' ? JSON.stringify({schema_version: 1, recording: recording(), ...listed}) + '\n' : describe(listed));
  } catch (error) {
    // The advice about the withdrawal key names a flag of the commands that write, which this one does not take.
    if (!(error instanceof CortexError) || !error.detail?.includes(SKIP_ADVICE)) throw error;
    throw new CortexError(error.code, error.detail.replace(SKIP_ADVICE, ''), error.cause);
  } finally {
    for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    store.close();
  }
}

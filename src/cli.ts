import { existsSync } from 'node:fs';
import { warnBackup } from './backup_warning.ts';
import { BatchError, parseBatch, runBatch } from './batch.ts';
import { checkSet, openSet, setRequest } from './bundle_set.ts';
import { aroundRestore } from './control.ts';
import { WithdrawnBefore } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { defaultLocation, requireDefault } from './location.ts';
import { parseReadWithStart, ReadError } from './read_batch.ts';
import { ProposalStore, refuseMainDatabase } from './proposal_store.ts';
import { runProposals } from './proposals_cli.ts';
import { noteRead } from './questions.ts';
import { fts5Problem, refuseInsideModelCall } from './runtime.ts';
import { readRequest } from './start.ts';
import { checkInput, CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const operations = ['observe', 'search', 'find', 'revoke', 'export', 'restore', 'batch', 'status', 'export-set', 'restore-set'] as const;
// Both put a copy back, with the same questions and the same answers.
const isRestore = (command: string | undefined) => command === 'restore' || command === 'restore-set';

async function readInput() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_BUNDLE_BYTES) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
}

// How long to wait for a running restore before failing with RESTORE_IN_PROGRESS.
function restoreWaitFromEnv(): number | undefined {
  const raw = process.env.CORTEX_RESTORE_WAIT_MS;
  if (raw === undefined) return undefined;
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new CortexError('INVALID_INPUT');
  return Number(raw);
}

// SC-014: the named options of the commands that store text. Skipping the check is for one command; `--keep`
// answers a `restore` that stopped. Undefined for anything else.
function answerFlags(command: string | undefined, flags: string[]) {
  const keep: string[] = [];
  let skip = false, noUses = false, compareWith: string | undefined;
  for (let i = 0; i < flags.length; i++) {
    if (flags[i] === '--skip-withdrawal-check' && !skip && (isRestore(command) || command === 'observe' || command === 'batch')) skip = true;
    else if (flags[i] === '--keep' && isRestore(command) && flags[i + 1]) keep.push(flags[++i]);
    else if (flags[i] === '--compare-with' && isRestore(command) && compareWith === undefined && flags[i + 1]) compareWith = flags[++i];
    else if (flags[i] === '--no-uses' && !noUses && (command === 'search' || command === 'find' || command === 'read')) noUses = true;
    else return undefined;
  }
  return {skipWithdrawalCheck: skip, keep, noUses, compareWith};
}

// SC-006 annex A7: `--default`, where the two paths go, names the default memory of the person; the commands of
// `proposals` and `controles` also take its queue. Anywhere else it is an argument like any other, and refused as such.
function withDefault(args: string[]): string[] {
  const at = ['proposals', 'review', 'controles'].includes(args[0]) ? 2 : 1;
  if (args[at] !== '--default') return args;
  const found = requireDefault();
  const queued = args[0] === 'proposals' || args[0] === 'controles' || args[0] === 'review' && args[1] !== 'list';
  const paths = [found.identity.path, found.database.path, ...queued ? [found.proposals.path] : []];
  return [...args.slice(0, at), ...paths, ...args.slice(at + 1)];
}

async function checkCopy(args: string[]) {
  if (args.length !== 1 || !args[0]) {
    process.stderr.write('Usage: cortex check-set <scope.json>\n');
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(args[0]);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  process.stdout.write(JSON.stringify(checkSet(identity.scope, await readInput())) + '\n');
}

async function main() {
  process.umask(0o077);
  refuseInsideModelCall();
  const given = process.argv.slice(2);
  // `where` only says where the default memory is: it takes no input and opens no file.
  if (given[0] === 'where') {
    if (given.length > 1) {
      process.stderr.write('Usage: cortex where\n');
      process.exitCode = 2;
      return;
    }
    process.stdout.write(JSON.stringify({schema_version: 1, ...defaultLocation()}) + '\n');
    return;
  }
  const args = withDefault(given);
  // SC-008 acceptance has its own arguments and reads no standard input.
  if (args[0] === 'proposals') return runProposals(args.slice(1));
  // SC-034: the notes with a date to check them again.
  if (args[0] === 'review') return (await import('./review_cli.ts')).reviewCommand(args.slice(1));
  // SC-035: the control questions of the person, with arguments of their own.
  if (args[0] === 'controles') return (await import('./control_cli.ts')).controlCommand(args.slice(1));
  if (args[0] === 'claims') return (await import('./claims_cli.ts')).runClaims(args.slice(1));
  // SC-036: whether a note can be used here and now.
  if (args[0] === 'usable') return (await import('./usable_cli.ts')).usableCommand(args.slice(1), given[1] === '--default', await readInput());
  if (args[0] === 'depends') return (await import('./dependencies_cli.ts')).runDepends(args.slice(1));
  if (args[0] === 'context') return (await import('./context_cli.ts')).runContext(args.slice(1));
  // SC-033: what was asked and not known.
  if (args[0] === 'preguntas') return (await import('./questions_cli.ts')).preguntasCommand(args.slice(1));
  // SC-026: episodes have their own file and arguments; nothing else loads them.
  if (args[0] === 'episodes') return (await import('./episodes_cli.ts')).runEpisodes(args.slice(1));
  // SC-004 A1: candidate lessons, from those episodes to the tidy tray.
  if (args[0] === 'lessons') return (await import('./lessons_cli.ts')).lessonsCommand(args.slice(1));
  // SC-012: the phone page takes no scope file or database, and only this command loads it.
  if (args[0] === 'phone') return (await import('./phone.ts')).phoneCommand(args.slice(1));
  // SC-013 annex A1: looks at a copy, so it takes no database.
  if (args[0] === 'check-set') return checkCopy(args.slice(1));
  // SC-025: the registry of sources has its own operations.
  if (args[0] === 'sources') return (await import('./sources_cli.ts')).sourcesCommand(args.slice(1));
  // `cortex import <folder>` has its own arguments, and writes only after an explicit yes.
  if (args[0] === 'import') return (await import('./import.ts')).importCommand(args.slice(1));
  // SC-017: setting a note aside and recovering it, with arguments of their own and no standard input.
  if (args[0] === 'set-aside' || args[0] === 'recover') return (await import('./set_aside_cli.ts')).setAsideCommand(args);
  // SC-019: the tidy tray.
  if (args[0] === 'ordenar') return (await import('./tidy_cli.ts')).tidyCommand(args.slice(1));
  // SC-018: what may leave for a language model, shown to the person. It sends nothing.
  if (args[0] === 'salida') return (await import('./egress_cli.ts')).salidaCommand(args.slice(1));
  // SC-022: the exam of that model. Only this command loads what reaches it.
  if (args[0] === 'modelo') return (await import('./model_cli.ts')).modeloCommand(args.slice(1));
  // SC-029: the criteria that answer the tray for the person.
  if (args[0] === 'criterio') return (await import('./criteria_cli.ts')).criteriaCommand(args.slice(1));
  // SC-006 annex A5: `check` takes no standard input, and only this command loads it.
  if (args[0] === 'check') return (await import('./check.ts')).checkCommand(args.slice(1));
  // SC-031: how often each note was delivered, and setting it to zero.
  if (args[0] === 'uses') return (await import('./uses_cli.ts')).usesCommand(args.slice(1));
  // SC-032: things with a name.
  if (args[0] === 'nombres') return (await import('./names_cli.ts')).namesCommand(args.slice(1));
  if (args[0] === 'agenda') return (await import('./agenda_cli.ts')).agendaCommand(args.slice(1));
  if (args[0] === 'research') return (await import('./research_cli.ts')).researchCommand(args.slice(1));
  // SC-030: from a text of work to proposals. Only this command and `modelo` load what reaches a model at once.
  if (args[0] === 'perceive') return (await import('./perceive_cli.ts')).perceiveCommand(args.slice(1));
  const [operation, configPath, databasePath, ...flags] = args;
  // SC-010 annex A2: `read`, the pair of `batch`, with a usage line of its own.
  const command = operation === 'read' ? 'read' : operations.find(value => value === operation);
  const answers = answerFlags(command, flags);
  // `--default` stands for both paths or for neither: it is never taken for the name of a database.
  if (!command || !configPath || !databasePath || databasePath === '--default' || !answers) {
    const name = command === 'read' ? 'read' : '<observe|search|find|revoke|export|restore|batch|status|export-set|restore-set>';
    process.stderr.write(`Usage: cortex ${name} <scope.json> <database>\n`);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = await readInput();
  // SC-010: every shape and input limit of a batch is checked before the database is opened.
  const batch = command === 'batch' ? parseBatch(input) : undefined;
  // As a batch, `read` is checked before the database is opened.
  if (command === 'read') parseReadWithStart(input);
  if (command === 'export-set') {
    setRequest(input, true);
    // A mistyped path would otherwise give an empty copy that looks good.
    if (!existsSync(databasePath)) {
      throw new CortexError('UNAVAILABLE', 'DATABASE_MISSING: there is no database at that path, so there is nothing to copy. Nothing was created');
    }
  }
  // SC-035: whatever refuses a restore from here on, its line says that there was no comparison.
  if (isRestore(command) && answers.compareWith !== undefined) {
    notComparable = {warning: 'CONTROL_QUESTIONS', operation: command, compared: false};
  }
  // Before the database is opened: a mistyped path of the copy leaves no empty database behind.
  if (command === 'restore-set') openSet(scope, input);
  // A runtime without FTS5 is left for the store to report.
  if (fts5Problem() === undefined && command !== 'read') checkInput(scope, command, input);
  // SC-035: the control questions of the database given to compare with are asked before anything is restored.
  const compared = isRestore(command) ? aroundRestore(command as 'restore', scope, answers.compareWith,
    () => new Store(databasePath, true), path => new Store(path, true), command === 'restore-set' ? openSet(scope, input).manifest.sections.control_questions : 0) : undefined;
  // SC-008: a restore invalidates the pending proposals of the namespace. The proposal store is
  // only touched when the operator names it, and it is opened before the main database so that
  // a path that is the main database is refused before anything is created.
  // The default memory has one queue, so with --default it is named too.
  const proposalsPath = !isRestore(command) ? undefined :
    process.env.CORTEX_PROPOSALS_DB || (given[1] === '--default' ? defaultLocation().proposals.path : undefined);
  // A store that does not exist has nothing to invalidate and is not created.
  if (proposalsPath) refuseMainDatabase(proposalsPath, databasePath);
  const proposals = proposalsPath && existsSync(proposalsPath) ?
    new ProposalStore(proposalsPath, {mainPath: databasePath, forRestore: true}) : undefined;
  try {
    // status and read only read, and must not create a database that is not there.
    const store = new Store(databasePath, command === 'status' || command === 'read', undefined, undefined,
      {exclusive: isRestore(command), restoreWaitMs: restoreWaitFromEnv(), ...answers,
        // What a hit says of a pending contradiction comes from the tray that the person names.
        tray: process.env.CORTEX_PROPOSALS_DB || undefined});
    try {
      let reply, done = false;
      try {
        reply = command === 'batch' ? runBatch(store, scope, batch!) :
          command === 'read' ? readRequest(store, scope, input) : store.execute(scope, command, input);
        done = true;
      } finally {
        // Also when the command is refused: an older database is said (SC-014 rule 8). A damaged ledger is
        // not repeated there: a refusal is one line, and the one it causes already says it.
        for (const warning of store.warnings) {
          if (done || warning.warning !== 'WITHDRAWAL_LEDGER_DAMAGED') process.stderr.write(JSON.stringify(warning) + '\n');
        }
      }
      process.stdout.write(JSON.stringify(reply) + '\n');
      if (command === 'search' || command === 'find' || command === 'read') store.delivered(scope, reply);
      noteRead(store, databasePath, scope.namespace, command, input, reply);
      if (store.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
      if (command === 'observe') warnBackup(store, scope);
      // A batch that only retires saves no record.
      if (batch?.observe.length) warnBackup(store, scope, 'the batch was saved');
    } finally {
      store.close();
    }
    // SC-035: once the store is closed, which lets go of the lock of the restore.
    const unsaid = compared?.(true);
    if (unsaid) process.stderr.write(JSON.stringify(unsaid) + '\n');
    // Said already: what fails from here on does not repeat it.
    notComparable = {};
    // Only once the restore has validated and applied: a rejected restore changes nothing, so
    // it must not end any proposal. If this step fails the restore stands, and the command
    // still exits with an error.
    try {
      proposals?.invalidateNamespace(scope.namespace);
    } catch (error) {
      if (!(error instanceof CortexError)) throw error;
      throw new CortexError(error.code, 'RESTORE_APPLIED_PROPOSALS_PENDING: the records are restored, but the pending ' +
        `proposals could not be ended (${error.detail ?? error.code}). If the database of that proposal store is lost ` +
        'for good, discard the proposal store.', error);
    }
  } catch (error) {
    // SC-035: said in the line of the refusal, which goes on being one.
    const unsaid = compared?.(false);
    if (unsaid) notComparable = {warning: unsaid.warning, operation: unsaid.operation, compared: unsaid.compared};
    throw error;
  } finally {
    proposals?.close();
  }
}

// SC-035: what the line of a refused restore also says.
let notComparable: object = {};

main().catch(error => {
  const code = error instanceof CortexError ? error.code :
    error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
  const detail = error instanceof CortexError ? error.detail : undefined;
  // SC-010: which item of a batch failed, or which limit; never its text or its key.
  // SC-014: which withdrawn records held the text; never the text.
  // SC-010 annex A2: which step of a read failed, and which limit.
  const context = error instanceof BatchError || error instanceof ReadError ? error.context :
    error instanceof WithdrawnBefore ? {record_ids: error.recordIds} : {};
  process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail}), ...context, ...notComparable}) + '\n');
  // Opt-in: the original cause is otherwise lost behind the generic code, which made an
  // intermittent CI failure undiagnosable. Never on by default.
  if (process.env.CORTEX_DIAGNOSE === '1' && code === 'UNAVAILABLE') {
    const raw = error instanceof CortexError ? error.cause : error;
    if (raw !== undefined) {
      const {name, message, errcode, errstr} = raw as {name?: unknown; message?: unknown; errcode?: unknown; errstr?: unknown};
      process.stderr.write(JSON.stringify({cause: {name: String(name), message: String(message), errcode, errstr}}) + '\n');
    }
  }
  process.exitCode = 1;
});

import { existsSync } from 'node:fs';
import { BatchError, parseBatch, runBatch } from './batch.ts';
import { WithdrawnBefore } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { ProposalStore, refuseMainDatabase } from './proposal_store.ts';
import { runProposals } from './proposals_cli.ts';
import { fts5Problem } from './runtime.ts';
import { backupWarning, checkInput, CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const operations = ['observe', 'search', 'revoke', 'export', 'restore', 'batch', 'status'] as const;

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

// On stderr, so the reply of observe keeps its shape. The note is already saved: a failure to
// measure never turns that into an error.
function warnBackup(store: Store, scope: {principal: string; namespace: string}) {
  try {
    const warning = backupWarning(store.backupStatus(scope));
    if (warning) process.stderr.write(JSON.stringify(warning) + '\n');
  } catch {
    process.stderr.write(JSON.stringify({warning: 'BACKUP_STATUS_UNKNOWN'}) + '\n');
  }
}

async function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  // SC-008 acceptance has its own arguments and reads no standard input.
  if (args[0] === 'proposals') return runProposals(args.slice(1));
  const [operation, configPath, databasePath, ...flags] = args;
  const command = operations.find(value => value === operation);
  // SC-014 rule 6: skipping the check is a named option of the commands that store text.
  const skip = flags.length === 1 && flags[0] === '--skip-withdrawal-check' &&
    (command === 'observe' || command === 'batch' || command === 'restore');
  if (!command || !configPath || !databasePath || (flags.length > 0 && !skip)) {
    process.stderr.write('Usage: cortex <observe|search|revoke|export|restore|batch|status> <scope.json> <database>\n');
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = await readInput();
  // SC-010: every shape and input limit of a batch is checked before the database is opened.
  const batch = command === 'batch' ? parseBatch(input) : undefined;
  // A runtime without FTS5 is left for the store to report.
  if (fts5Problem() === undefined) checkInput(scope, command, input);
  // SC-008: a restore invalidates the pending proposals of the namespace. The proposal store is
  // only touched when the operator names it, and it is opened before the main database so that
  // a path that is the main database is refused before anything is created.
  const proposalsPath = command === 'restore' ? process.env.CORTEX_PROPOSALS_DB : undefined;
  // A store that does not exist has nothing to invalidate and is not created.
  if (proposalsPath) refuseMainDatabase(proposalsPath, databasePath);
  const proposals = proposalsPath && existsSync(proposalsPath) ?
    new ProposalStore(proposalsPath, {mainPath: databasePath, forRestore: true}) : undefined;
  try {
    // status only reads, and must not create a database that is not there.
    const store = new Store(databasePath, command === 'status', undefined, undefined,
      {exclusive: command === 'restore', restoreWaitMs: restoreWaitFromEnv(), skipWithdrawalCheck: skip});
    try {
      const reply = command === 'batch' ? runBatch(store, scope, batch!) : store.execute(scope, command, input);
      process.stdout.write(JSON.stringify(reply) + '\n');
      if (command === 'observe') warnBackup(store, scope);
      if (store.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    } finally {
      store.close();
    }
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
  } finally {
    proposals?.close();
  }
}

main().catch(error => {
  const code = error instanceof CortexError ? error.code :
    error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
  const detail = error instanceof CortexError ? error.detail : undefined;
  // SC-010: which item of a batch failed, or which limit; never its text or its key.
  // SC-014: which withdrawn records held the text; never the text.
  const context = error instanceof BatchError ? error.context :
    error instanceof WithdrawnBefore ? {record_ids: error.recordIds} : {};
  process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail}), ...context}) + '\n');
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

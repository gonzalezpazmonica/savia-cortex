// The local acceptance channel of SC-008 (decision 2, option A): list, show, accept and reject. It is the
// only place that accepts or rejects; no MCP tool imports it. It does not resist whoever can run commands
// as the operator (SC-008 decision 2): an assistant with a shell can run it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { warnBackup } from './backup_warning.ts';
import { CortexError, WithdrawnBefore } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { ProposalStore } from './proposal_store.ts';
import { describe, describeList, describeOutcome, explain, shellQuote } from './proposal_view.ts';
import { Store } from './store.ts';

export const PROPOSALS_USAGE = `Usage: cortex proposals list <scope.json> <database> <proposal-store> [--all] [--json]
       cortex proposals show <scope.json> <database> <proposal-store> <id> [--json]
       cortex proposals accept <scope.json> <database> <proposal-store> <id> --hash <payload_hash> [--json]
                               [--despite-withdrawal <record_id>]... [--skip-withdrawal-check]
       cortex proposals reject <scope.json> <database> <proposal-store> <id> [--json]
`;

const VERBS = ['list', 'show', 'accept', 'reject'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; proposalStore: string; id: string; hash: string; json: boolean; all: boolean;
  despite: string[]; skip: boolean};

function parse(argv: string[]): Args | undefined {
  const positional: string[] = [];
  let json = false, all = false, hash: string | undefined, skip = false;
  const despite: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && !json) json = true;
    else if (arg === '--all' && !all) all = true;
    else if (arg === '--hash' && hash === undefined && i + 1 < argv.length) hash = argv[++i];
    else if (arg === '--despite-withdrawal' && i + 1 < argv.length) despite.push(argv[++i]);
    else if (arg === '--skip-withdrawal-check' && !skip) skip = true;
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const verb = VERBS.find(value => value === positional[0]);
  if (!verb || positional.length !== (verb === 'list' ? 4 : 5) || positional.some(value => !value) ||
      (hash !== undefined) !== (verb === 'accept') || (all && verb !== 'list') ||
      ((despite.length > 0 || skip) && verb !== 'accept')) return undefined;
  const [, scopePath, database, proposalStore, id = ''] = positional;
  return {verb, scopePath, database, proposalStore, id, hash: hash ?? '', json, all, despite, skip};
}

// The command the person can copy to decide, with the same files this one was given.
function commandFor(args: Args, verb: Verb, extra: string[]): string {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  return [process.execPath, '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli,
    'proposals', verb, args.scopePath, args.database, args.proposalStore, ...extra].map(shellQuote).join(' ');
}

// JSON.stringify leaves direction and invisible characters as they are; escaped, the value parses the same
// and cannot reorder a terminal.
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
    found => [...Array(found.length).keys()].map(i => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));
}

function run(args: Args): number {
  const identity = loadIdentity(args.scopePath);
  const {scope} = identity;
  // Acceptance alone goes on with an expired identity, to end the proposal and say so (SC-008 A1, G4).
  if (args.verb !== 'accept' && isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  // Nothing here creates a database or a proposal store: a mistyped path must not.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  if (!existsSync(args.proposalStore)) throw new CortexError('UNAVAILABLE', 'there is no proposal store at that path');
  // The proposal store first: with the two paths swapped it refuses a file with records before anything is
  // written. Then the database, for writing: it recovers an interrupted write.
  const open = () => new ProposalStore(args.proposalStore, {mainPath: args.database});
  let proposals: ProposalStore;
  try {
    proposals = open();
  } catch (error) {
    // A database from before the restore mark: a local command creates it (SC-008 A1, G6). The proposal
    // store has passed its own checks by then.
    if (!(error instanceof CortexError && error.detail?.startsWith('NO_RESTORE_MARK'))) throw error;
    new Store(args.database).close();
    proposals = open();
  }
  try {
    const main = new Store(args.database, false, undefined, undefined, {skipWithdrawalCheck: args.skip});
    try {
      const print = (data: Record<string, unknown>, human: () => string) =>
        process.stdout.write(args.json ? safeJson({schema_version: 1, ...data}) + '\n' : human());
      // What a revocation would take away, read from the database as it is now.
      const target = (id: unknown) => {
        try {
          const record = main.execute(scope, 'get', {record_id: id}) as {version: number; text: string | null; source_ref: string};
          // Hidden by the ledger alone (SC-014 rule 8): still live here, so accepting would erase it.
          const byLedger = main.warnings.some(warning => warning.warning === 'WITHDRAWN_BY_LEDGER' &&
            warning.record_ids?.includes(String(id)));
          return {...record, ...(byLedger ? {version: 1} : {}), dependents: main.dependents(scope.namespace, String(id))};
        } catch (error) {
          if (error instanceof CortexError && error.code === 'NOT_FOUND') return undefined;
          throw error;
        }
      };
      // Accepting reads the ledger on its way; the others say it here (SC-014 rule 8).
      if (args.verb !== 'accept') main.checkLedger(scope.namespace);
      if (args.verb === 'list') {
        const listed = proposals.list(args.all ? {} : {state: 'PENDING'}, scope);
        // One proposal the clock cannot judge does not hide the others: it is named without its text.
        const views = listed.map(item => {
          try { return proposals.show(item.proposal_id, scope); } catch (error) {
            if (error instanceof CortexError && error.detail?.startsWith('CLOCK_BEHIND_PROPOSAL:')) {
              return {...item, payload: null, withheld: 'CLOCK_BEHIND_PROPOSAL' as const};
            }
            throw error;
          }
        });
        print({proposals: views.map(item => 'withheld' in item ? item : describe(item, target).data)},
          () => describeList(views, (verb, id) => commandFor(args, verb, [id]), process.stdout.columns));
        return 0;
      }
      if (args.verb === 'show') {
        const view = proposals.show(args.id, scope);
        // SC-014 rule 5: the person is told before deciding. A key problem does not hide the proposal.
        let withdrawn: ReturnType<Store['withdrawnBefore']> = [];
        let problem: string | undefined;
        const text = view.operation === 'observe' ? view.payload?.text : undefined;
        if (typeof text === 'string') {
          try { withdrawn = main.withdrawnBefore(view.namespace, text); } catch (error) {
            if (!(error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_'))) throw error;
            problem = error.detail;
          }
        }
        const described = describe(view, target, withdrawn, problem);
        const answer = withdrawn.flatMap(entry => ['--despite-withdrawal', entry.record_id]);
        print({proposal: described.data}, () => described.text({
          accept: commandFor(args, 'accept', [view.proposal_id, '--hash', view.payload_hash, ...answer]),
          reject: commandFor(args, 'reject', [view.proposal_id]),
        }, process.stdout.columns));
        return 0;
      }
      if (args.verb === 'reject') {
        proposals.reject(args.id, scope, main);
        print({outcome: 'rejected', proposal_id: args.id},
          () => 'Rechazada. No se ha cambiado ningún recuerdo y el texto propuesto se ha borrado de la cola.\n');
        return 0;
      }
      const outcome = proposals.accept(args.id, args.hash, scope,
        {main, identityExpired: () => isExpired(identity), despite: args.despite});
      let watermark: string | undefined;
      let watermarkProblem: string | undefined;
      if (outcome.applied && outcome.proposal.operation === 'revoke') {
        // The change stands either way; what may fail is only the code the operator has to keep.
        try { watermark = main.watermark(scope.namespace); } catch (error) {
          watermarkProblem = error instanceof CortexError ? error.detail ?? error.code : 'UNAVAILABLE';
        }
      }
      const accepted = outcome.state === 'ACCEPTED';
      if (main.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
      print({
        outcome: accepted ? 'accepted' : 'not_accepted', proposal_id: outcome.proposal.proposal_id, state: outcome.state,
        operation: outcome.proposal.operation, already_decided: outcome.repeated, error: outcome.failure_code,
        applied: outcome.applied, ...(watermark === undefined ? {} : {watermark}),
        ...(watermarkProblem === undefined ? {} : {watermark_problem: watermarkProblem}),
      }, () => describeOutcome(outcome, watermark, watermarkProblem));
      // Only an accepted note takes room in a backup, as with observe; a withdrawal saves no record.
      if (accepted && outcome.proposal.operation === 'observe') warnBackup(main, scope);
      return accepted ? 0 : 1;
    } finally {
      for (const warning of main.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      main.close();
    }
  } finally {
    proposals.close();
  }
}

export function runProposals(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(PROPOSALS_USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    process.exitCode = run(args);
  } catch (error) {
    // The code line is the contract; the sentence under it is for the person.
    const code = error instanceof CortexError ? error.code :
      error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
    const detail = error instanceof CortexError ? error.detail : undefined;
    const ids = error instanceof WithdrawnBefore ? {record_ids: error.recordIds} : {};
    process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail}), ...ids}) + '\n');
    if (!args.json) process.stderr.write(explain(code, detail) + '\n');
    process.exitCode = 1;
  }
}

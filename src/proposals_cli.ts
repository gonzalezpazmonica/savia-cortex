// The local acceptance channel of SC-008 (decision 2, option A): list, show, accept and reject. It is the
// only place that accepts or rejects; no MCP tool imports it. It does not resist whoever can run commands
// as the operator (SC-008 decision 2): an assistant with a shell can run it.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { warnBackup } from './backup_warning.ts';
import { CortexError, SimilarExists, WithdrawnBefore } from './errors.ts';
import { withdrawn } from './control.ts';
import { PAYLOADS, wordsIn } from './words.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { describeName } from './names_view.ts';
import { ProposalStore, type ProposalView } from './proposal_store.ts';
import { commandLine, describe, describeHistory, describeList, describeOutcome, describeRejection, describeRested, describeVersions, explain,
  type Same } from './proposal_view.ts';
import { correctedLabels, NO_FIELDS, sharedLabels, type Target } from './schema.ts';
import { Store } from './store.ts';
import { inherited, present, saidFrom, type Validity } from './validity.ts';

export const PROPOSALS_USAGE = `Usage: cortex proposals list <scope.json> <database> <proposal-store> [--all] [--json]
       cortex proposals show <scope.json> <database> <proposal-store> <id> [--json]
       cortex proposals accept <scope.json> <database> <proposal-store> <id> --hash <payload_hash> [--json]
                               [--despite-withdrawal <record_id>]... [--skip-withdrawal-check] [--keep-both]
       cortex proposals reject <scope.json> <database> <proposal-store> <id> [--json]
       cortex proposals history <scope.json> <database> <proposal-store> [<record_id>] [--json]
       cortex proposals history <scope.json> <database> <proposal-store> <record_id> --with-text [--json]
`;

const VERBS = ['list', 'show', 'accept', 'reject', 'history'] as const;
type Verb = typeof VERBS[number];
type Args = {verb: Verb; scopePath: string; database: string; proposalStore: string; id: string; hash: string; json: boolean; all: boolean;
  despite: string[]; skip: boolean; keepBoth: boolean; withText: boolean};

const WITHHELD = '(retenido: dice algo que se retiró; rechaza la propuesta)';

function parse(argv: string[]): Args | undefined {
  const positional: string[] = [];
  let json = false, all = false, hash: string | undefined, skip = false, keepBoth = false, withText = false;
  const despite: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json' && !json) json = true;
    else if (arg === '--all' && !all) all = true;
    else if (arg === '--hash' && hash === undefined && i + 1 < argv.length) hash = argv[++i];
    else if (arg === '--despite-withdrawal' && i + 1 < argv.length) despite.push(argv[++i]);
    else if (arg === '--skip-withdrawal-check' && !skip) skip = true;
    else if (arg === '--keep-both' && !keepBoth) keepBoth = true;
    else if (arg === '--with-text' && !withText) withText = true;
    else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const verb = VERBS.find(value => value === positional[0]);
  const counts = verb === 'list' ? [4] : verb === 'history' && !withText ? [4, 5] : [5];
  if (!verb || !counts.includes(positional.length) || positional.some(value => !value) ||
      (hash !== undefined) !== (verb === 'accept') || (all && verb !== 'list') || (withText && verb !== 'history') ||
      ((despite.length > 0 || skip || keepBoth) && verb !== 'accept')) return undefined;
  const [, scopePath, database, proposalStore, id = ''] = positional;
  return {verb, scopePath, database, proposalStore, id, hash: hash ?? '', json, all, despite, skip, keepBoth, withText};
}

// The command the person can copy to decide, with the same files this one was given.
function commandFor(args: Args, verb: Verb, extra: string[]): string {
  const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
  return commandLine([process.execPath, '--disable-warning=ExperimentalWarning', '--experimental-strip-types', cli,
    'proposals', verb, args.scopePath, args.database, args.proposalStore, ...extra]);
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
      // Accepting reads the ledger on its way; the others say it here (SC-014 rule 8).
      const byLedger = new Set(args.verb === 'accept' ? [] : main.checkLedger(scope.namespace));
      // The notes that a proposal is about: one, or the several that a correction replaces.
      const several = (view: ProposalView) => (view.payload?.replaces as Target[] | undefined)?.map(item => item.record_id);
      // The unions that withdrawing a note would undo, with what each of their notes says (SC-008 annex A6).
      const joined = (id: string) => {
        const undoing = main.undoing(scope.namespace, id);
        const text = (name: string) => main.asideText(scope.namespace, name) ??
          main.history(scope.namespace, name).find(version => version.record_id === name)?.text ?? null;
        return {...undoing, itself: main.isUnion(scope.namespace, id),
          texts: new Map([...undoing.undone, ...undoing.returns, ...undoing.also_withdrawn].map(name => [name, text(name)]))};
      };
      // What a revocation would take away, read from the database as it is now.
      const target = (id: unknown) => {
        try {
          const record = main.note(scope, String(id));
          // Hidden by the ledger alone (SC-014 rule 8): still live here, so accepting would erase it.
          // SC-017: the person decides seeing the text, also of a note set aside.
          const aside = record.status === 'set_aside' ? {aside: true, text: main.asideText(scope.namespace, String(id)) ?? null} : {};
          const [dated] = (main.reader(scope).review({all: true}) as {items: Array<{record_id: string; date: string}>}).items
            .filter(item => item.record_id === String(id));
          return {...record, ...aside, ...(dated && {date: dated.date}), ...(byLedger.has(String(id)) ? {version: 1} : {}), dependents: main.dependents(scope.namespace, String(id)),
            replaced: main.isReplaced(scope.namespace, String(id)), textHere: main.isHistory(scope.namespace, String(id)), keepsText: main.keepsText(scope.namespace, String(id)),
            earlier: main.earlierVersions(scope.namespace, String(id)), union: joined(String(id))};
        } catch (error) {
          if (error instanceof CortexError && error.code === 'NOT_FOUND') return undefined;
          throw error;
        }
      };
      // SC-036: the words of a proposed scope are not repeated when they are a withdrawn text. The hash is that of what was proposed.
      const tellable = <T extends ProposalView>(view: T): T => !view.payload?.scope ? view :
        {...view, payload: {...view.payload, scope: main.wordsToTell(view.namespace, view.payload as Validity).scope}};
      // What the proposed text meets in the database: the notes that hold it and, if none does, whether it was
      // withdrawn before. What a yes would do depends on both.
      const check = (view: ProposalView) => {
        // SC-014 rule 5: the person is told before deciding. A key problem does not hide the proposal.
        let withdrawn: ReturnType<Store['withdrawnBefore']> = [];
        let problem: string | undefined;
        const text = view.state !== 'PENDING' || view.operation === 'revoke' || view.operation === 'link' || view.operation === 'review' ? undefined : view.payload?.text;
        // The note being corrected is not a duplicate of its own replacement.
        const same: Same = {identical: [], similar: []};
        if (typeof text === 'string') {
          const except = view.operation === 'correct' ? several(view) ?? [String(view.payload!.record_id)] : [];
          const labels = correctedLabels(view.payload!, except.length === 0 ? NO_FIELDS : sharedLabels(except.map(id => target(id) ?? NO_FIELDS)));
          // SC-036: of notes that differ and a correction that does not say, no copy is looked for: the yes would be refused.
          let held: Validity = {};
          try {
            const before = except.map(id => present(target(id) ?? {}));
            held = inherited(before.length === 0 ? [{}] : before, saidFrom(view.payload!, true));
          } catch (error) {
            if (!(error instanceof CortexError)) throw error;
          }
          const found = main.sameText(view.namespace, text, except, labels, held);
          same.identical = found.identical;
          same.similar = found.similar.map(record_id => {
            const {text, kind, project} = main.note(scope, record_id);
            return {record_id, text: String(text), kind, project};
          });
        }
        // A text that is already kept is not stored again, so there is nothing to ask about it.
        // A note that replaces others is asked anyway: what it says takes their place (SC-008 annex A6).
        if (typeof text === 'string' && (same.identical.length === 0 || view.operation === 'correct')) {
          try { withdrawn = main.withdrawnBefore(view.namespace, text, view.operation === 'correct'); } catch (error) {
            if (!(error instanceof CortexError && error.detail?.startsWith('WITHDRAWAL_'))) throw error;
            problem = error.detail;
          }
        }
        const ids = view.state === 'PENDING' ? several(view) : undefined;
        const refused = view.state === 'PENDING' && view.operation === 'link' && view.payload ?
          main.linkRefusal(view.namespace, view.payload) : undefined;
        return {withdrawn, problem, same, together: ids && main.replacing(scope.namespace, ids), refused};
      };
      // SC-032 and SC-034: no words of their proposals that say something withdrawn are shown, also while they wait
      // (src/words.ts). Of a provenance, each of what it says.
      const unsaid = (view: ProposalView): ProposalView => {
        const payload = view.payload;
        if (payload === null) return view;
        const fields = wordsIn(PAYLOADS[view.operation]).map(({field}) => field).filter(field => payload[field] !== undefined);
        const texts = fields.flatMap(field => Object.values(Object(payload[field]) === payload[field] ? payload[field] as object : [payload[field]]));
        if (texts.length === 0) return view;
        const barred = withdrawn(main, scope.namespace, [], texts.map(String)).texts;
        const kept = (value: unknown) => barred.has(String(value)) ? WITHHELD : value;
        return {...view, payload: {...payload, ...Object.fromEntries(fields.map(field => {
          const value = payload[field];
          return [field, Object(value) === value ? Object.fromEntries(Object.entries(value as object).map(([name, said]) => [name, kept(said)])) : kept(value)];
        }))}};
      };
      const named = (view: ProposalView) => describeName(unsaid(view), main.things(scope.namespace));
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
        // Only a program reads the effect of each one, and checking it reads the whole namespace.
        const data = !args.json ? [] : views.map(item => {
          // Withheld by the clock: nothing of it can be checked.
          if ('withheld' in item) return {...item, effect: {code: 'unknown'}};
          if (item.operation === 'entity') return named(item).data;
          const {withdrawn, problem, same, together, refused} = check(item);
          return describe(unsaid(tellable(item)), target, withdrawn, problem, same, together, refused).data;
        });
        print({proposals: data},
          () => describeList(views.map(unsaid), (verb, id) => commandFor(args, verb, [id]), process.stdout.columns));
        return 0;
      }
      if (args.verb === 'show') {
        const view = proposals.show(args.id, scope);
        if (view.operation === 'entity') {
          const described = named(view);
          print({proposal: described.data}, () => described.text({
            accept: commandFor(args, 'accept', [view.proposal_id, '--hash', view.payload_hash]),
            reject: commandFor(args, 'reject', [view.proposal_id]),
          }));
          return 0;
        }
        const {withdrawn, problem, same, together, refused} = check(view);
        const described = describe(unsaid(tellable(view)), target, withdrawn, problem, same, together, refused);
        const answer = [...withdrawn.flatMap(entry => ['--despite-withdrawal', entry.record_id]),
          ...(same.identical.length === 0 && same.similar.length > 0 ? ['--keep-both'] : [])];
        print({proposal: described.data}, () => described.text({
          accept: commandFor(args, 'accept', [view.proposal_id, '--hash', view.payload_hash, ...answer]),
          reject: commandFor(args, 'reject', [view.proposal_id]),
        }, process.stdout.columns));
        return 0;
      }
      if (args.verb === 'history' && args.withText) {
        const {data, text} = describeVersions(main.history(scope.namespace, args.id));
        print({supersessions: main.supersessions(scope.namespace, args.id), versions: data}, () => text(process.stdout.columns));
        return 0;
      }
      if (args.verb === 'history') {
        const found = main.supersessions(scope.namespace, args.id || undefined).map(row => ({...row,
          text: (main.execute(scope, 'get', {record_id: row.new_id}) as {text: string | null}).text}));
        // The text is on the screen for a person only; a program asks for it by identifier.
        print({supersessions: found.map(({text, ...row}) => row)}, () => describeHistory(found, process.stdout.columns));
        return 0;
      }
      if (args.verb === 'reject') {
        proposals.reject(args.id, scope, main);
        // A no after a cut withdrawal does not bring its note back. All of them, not the ones the warning lists.
        const hidden = main.checkLedger(scope.namespace);
        // Nor does it bring back the old versions that the withdrawal had already named.
        const versions = main.withheldVersions(scope.namespace);
        const named = [...hidden, ...versions];
        print({outcome: 'rejected', proposal_id: args.id, ...(named.length === 0 ? {} : {withdrawn_by_ledger: named})},
          () => describeRejection(hidden, versions));
        return 0;
      }
      const outcome = proposals.accept(args.id, args.hash, scope,
        {main, identityExpired: () => isExpired(identity), despite: args.despite, keepBoth: args.keepBoth,
          door: 'terminal'});
      let watermark: string | undefined;
      let watermarkProblem: string | undefined;
      // A correction names the replaced note in the ledger too, so the code changes with it.
      if (outcome.applied && (outcome.proposal.operation === 'revoke' || outcome.proposal.operation === 'correct')) {
        // The change stands either way; what may fail is only the code the operator has to keep.
        try { watermark = main.watermark(scope.namespace); } catch (error) {
          watermarkProblem = error instanceof CortexError ? error.detail ?? error.code : 'UNAVAILABLE';
        }
      }
      const accepted = outcome.state === 'ACCEPTED';
      // SC-007 annex A7: kept with the receipt, so that a repeated yes says the same.
      const rested = !accepted || !['revoke', 'correct'].includes(outcome.proposal.operation) ? undefined :
        main.acceptances([{...scope, id: args.id}])[0]?.[1].rested_on_it;
      const corrected = outcome.proposal.operation !== 'correct' ? [] :
        several(outcome.proposal) ?? [outcome.proposal.payload?.record_id].filter(id => typeof id === 'string');
      const kept = !accepted || corrected.length === 0 ? undefined :
        corrected.filter(id => main.isHistory(scope.namespace, id)).length;
      if (main.mirrorLinked) process.stderr.write(JSON.stringify({warning: 'WITHDRAWAL_MIRROR_NOT_WRITTEN'}) + '\n');
      print({
        outcome: accepted ? 'accepted' : 'not_accepted', proposal_id: outcome.proposal.proposal_id, state: outcome.state,
        operation: outcome.proposal.operation, already_decided: outcome.repeated, error: outcome.failure_code,
        applied: outcome.applied, ...(outcome.alreadySaved ? {already_saved: true} : {}), ...(watermark === undefined ? {} : {watermark}),
        ...(watermarkProblem === undefined ? {} : {watermark_problem: watermarkProblem}),
        ...(rested === undefined ? {} : {rested_on_it: rested}),
      }, () => {
        const returned = main.warnings.find(warning => warning.warning === 'UNION_UNDONE')?.record_ids;
        return describeOutcome(outcome, watermark, watermarkProblem, kept, returned?.length,
          returned && main.setAsideAmong(scope.namespace, returned).length) + describeRested(rested, outcome.proposal.operation);
      });
      // Only an accepted note takes room in a backup, as with observe; a withdrawal saves no record.
      if (accepted && (outcome.proposal.operation === 'observe' || outcome.proposal.operation === 'correct') && !outcome.alreadySaved) warnBackup(main, scope);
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
    const ids = error instanceof WithdrawnBefore || error instanceof SimilarExists ? {record_ids: error.recordIds} : {};
    process.stderr.write(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail}), ...ids}) + '\n');
    if (!args.json) process.stderr.write(explain(code, detail) + '\n');
    process.exitCode = 1;
  }
}

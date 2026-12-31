// SC-017: `cortex set-aside` and `cortex recover`. Without --yes each says what it would do and changes nothing.
import { existsSync } from 'node:fs';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { Store } from './store.ts';

export const SET_ASIDE_USAGE = `Usage: cortex set-aside <scope.json> <database> <record_id> --version <n> [--yes]
       cortex set-aside <scope.json> <database> --list [--skip <n>]
       cortex recover <scope.json> <database> <record_id> --version <n> [--yes]
                      [--despite-withdrawal <record_id>]... [--skip-withdrawal-check]
`;

type Args = {action: 'set_aside' | 'recover'; scopePath: string; database: string; id?: string; version?: number;
  yes: boolean; list: boolean; skip?: number; despite: string[]; skipCheck: boolean};

function parse([verb, ...argv]: string[]): Args | undefined {
  const positional: string[] = [];
  const numbers: {'--version'?: number; '--skip'?: number} = {};
  const despite: string[] = [];
  let yes = false, list = false, skipCheck = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--yes' && !yes) yes = true;
    else if (arg === '--list' && !list) list = true;
    else if (arg === '--despite-withdrawal' && verb === 'recover' && argv[i + 1]) despite.push(argv[++i]);
    else if (arg === '--skip-withdrawal-check' && verb === 'recover' && !skipCheck) skipCheck = true;
    else if ((arg === '--version' || arg === '--skip') && numbers[arg] === undefined && /^\d{1,15}$/.test(argv[i + 1] ?? '')) {
      numbers[arg] = Number(argv[++i]);
    } else if (arg.startsWith('--')) return undefined;
    else positional.push(arg);
  }
  const [scopePath, database, id] = positional;
  const {'--version': version, '--skip': skip} = numbers;
  const fits = list ? verb === 'set-aside' && positional.length === 2 && version === undefined && !yes :
    positional.length === 3 && version !== undefined && skip === undefined;
  if (!fits || positional.some(value => !value)) return undefined;
  return {action: verb === 'recover' ? 'recover' : 'set_aside', scopePath, database, id, version, yes, list, skip, despite, skipCheck};
}

// What the person is told before and after, besides the note itself.
function detail(action: Args['action'], already: boolean, applied: boolean, affected: number, conclusions: number,
                withdrawn: string[], held: boolean): string {
  const aside = action === 'set_aside';
  if (already) return aside ? 'The note is already set aside. Nothing was changed.' : 'The note is not set aside. Nothing was changed.';
  const todo = (answer = '') => applied ? '' : ` Nothing was changed. To do it, repeat the command adding ${answer}--yes.`;
  // Another setting aside keeps it, and all that derives from it, as they are.
  if (held) {
    return (aside ? `${applied ? 'The note is' : 'The note would be'} set aside on its own too. It was already not in use, ` +
      'because it derives from a note that is set aside (held_by): recovering that one alone will not bring it back.' :
      `${applied ? 'The note is' : 'The note would be'} no longer set aside on its own, but it is still not in use: it derives ` +
        'from a note that is set aside (held_by). To use it again, recover that one.') + todo();
  }
  const others = affected === 0 ? '' : ` ${affected} note(s) that derive from it (also_affected) ` +
    `${aside ? (applied ? 'are no longer served until it is recovered.' : 'would not be served until it is recovered.') :
      (applied ? 'are served again.' : 'would be served again.')}`;
  const claimed = conclusions === 0 ? '' : ` ${conclusions} conclusion(s) that rest on it or on those (also_claims) ` +
    `${aside ? (applied ? 'lose that support until it is recovered.' : 'would lose that support until it is recovered.') :
      (applied ? 'have it again.' : 'would have it again.')}`;
  const what = aside ?
    (applied ? 'The note is set aside: it is not used, it is kept and it can be recovered.' :
      'The note would stop being used: searches and lists would not give it. It is kept and can be recovered.') :
    (applied ? 'The note is in use again, as it was.' : 'The note would be in use again, as it was.');
  const before = withdrawn.length === 0 ? '' : ' Its text, or a part of it, was withdrawn before, in another note (withdrawn_before).' +
    (applied ? ' Your answer is recorded.' : '');
  const answer = withdrawn.map(id => `--despite-withdrawal ${id} `).join('');
  return what + others + claimed + before + todo(answer);
}

// Characters that could reorder or hide what a terminal shows are escaped; the value parses the same.
const safeJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
  found => [...Array(found.length).keys()].map(i => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));

export function setAsideCommand(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(SET_ASIDE_USAGE);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(args.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  // A mistyped path must not create a database.
  if (!existsSync(args.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const store = new Store(args.database, args.list || !args.yes, undefined, undefined, {skipWithdrawalCheck: args.skipCheck});
  try {
    let reply;
    if (args.list) reply = store.reader(scope).set_aside(args.skip === undefined ? {} : {skip: args.skip});
    else {
      const done = store.setAside(scope, args.action, {record_id: args.id, expected_version: args.version,
        ...(args.despite.length > 0 ? {despite_withdrawal: args.despite} : {})}, args.yes);
      reply = {applied: args.yes, ...done, detail: detail(args.action, done.already, args.yes, done.also_affected.length, done.also_claims.length,
        (done.withdrawn_before ?? []).map(entry => entry.record_id), done.held_by !== undefined)};
    }
    process.stdout.write(safeJson(reply) + '\n');
  } finally {
    for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    store.close();
  }
}

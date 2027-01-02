// `cortex usable <scope.json> <database>`, SC-036: the one question of a program before it applies a saved rule. The
// question comes in standard input. It reads only, and creates no database.
import { isExpired, loadIdentity } from './identity.ts';
import { defaultLocation } from './location.ts';
import { CortexError, Store } from './store.ts';
import { isPending, type Answer } from './validity.ts';

export const USABLE_USAGE = 'Usage: cortex usable <scope.json> <database>\n';

// `byDefault`: the queue of the default memory is looked at too. Otherwise the one CORTEX_PROPOSALS_DB names, if any.
export function usableCommand(args: string[], byDefault: boolean, input: unknown) {
  const [scopePath, database] = args;
  if (args.length !== 2 || !scopePath || !database) {
    process.stderr.write(USABLE_USAGE);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const store = new Store(database, true);
  try {
    let reply = store.reader(identity.scope).usable(input as Record<string, unknown>) as Answer;
    const proposals = process.env.CORTEX_PROPOSALS_DB || (byDefault ? defaultLocation().proposals.path : undefined);
    if (reply.reason === 'not_found' && proposals && isPending(proposals, identity.scope, reply.record_id, store.restoreMark())) reply = {...reply, reason: 'pending'};
    process.stdout.write(JSON.stringify(reply) + '\n');
  } finally {
    for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    store.close();
  }
}

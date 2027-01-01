// SC-034: `cortex review`. `list` reads which notes wait to be checked; `propose` and `suggest` leave proposals in the
// queue of SC-008, which only `cortex proposals accept` applies. Nothing here changes a note.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { ProposalStore } from './proposal_store.ts';
import type { Scope } from './schema.ts';
import { Store } from './store.ts';
import { suggestDates } from './review_suggest.ts';

const USAGE = `Usage: cortex review list <scope.json> <database> [--all]
       cortex review propose <scope.json> <database> <proposal-store>   (one JSON object on standard input)
       cortex review suggest <scope.json> <database> <proposal-store>
`;
const MAX_INPUT = 512 * 1024;

async function readInput(): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(Buffer.from(chunk));
  }
  const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CortexError('INVALID_INPUT');
  return value;
}

// What the person does not have to write by hand: where it comes from, a key of its own for each command and, of a new
// note, the version. What the input says is kept.
const completed = (tool: string, input: Record<string, unknown>) => ({
  provenance: {source_ref: 'cortex:terminal', observed_at: new Date().toISOString()}, idempotency_key: `terminal:${randomUUID()}`,
  ...(tool === 'observe' && {expected_version: 0}), ...input});

// A text with no note named is a new note with its date, one with a note named is its correction, and no text is the
// answer to a review.
const toolOf = (input: Record<string, unknown>) =>
  input.text === undefined ? 'review' : input.record_id === undefined && input.replaces === undefined ? 'observe' : 'correct';

export async function reviewCommand(args: string[]) {
  const [verb, ...rest] = args;
  const all = verb === 'list' && rest.at(-1) === '--all';
  const paths = all ? rest.slice(0, -1) : rest;
  if (!['list', 'propose', 'suggest'].includes(verb) || paths.length !== (verb === 'list' ? 2 : 3) || paths.some(path => !path || path.startsWith('--'))) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const [scopePath, database, proposalStore] = paths;
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const scope: Scope = identity.scope;
  const input = verb === 'propose' ? await readInput() : undefined;
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  const print = (data: object) => process.stdout.write(JSON.stringify(data) + '\n');
  if (verb === 'list') {
    const store = new Store(database, true);
    try {
      print(store.reader(scope).review({all}) as object);
    } finally {
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
      store.close();
    }
    return;
  }
  // A database from before the restore mark takes it here, as for the other local commands on the queue.
  const main = new Store(database);
  try {
    if (verb === 'suggest') {
      print({schema_version: 1, proposed: suggestDates(main, scope, proposalStore)});
      return;
    }
    const proposals = new ProposalStore(proposalStore, {mainPath: database});
    try {
      const tool = toolOf(input!);
      print(proposals.create(scope, tool, completed(tool, input!)));
    } finally {
      proposals.close();
    }
  } finally {
    main.close();
  }
}

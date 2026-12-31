// `cortex episodes` (SC-026, PROPOSED): record, list, show and forget. It is the only thing that reaches
// src/episode_store.ts, and src/cli.ts loads it for this command alone. Nothing records on its own.
import { existsSync } from 'node:fs';
import { checkEpisode, EpisodeStore, refuseWithdrawn } from './episode_store.ts';
import { CortexError, WithdrawnBefore } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { Store } from './store.ts';

export const EPISODES_USAGE = `Usage: cortex episodes record <scope.json> <database> <episode-file>   (the episode as JSON on standard input)
       cortex episodes list <scope.json> <database> <episode-file>
       cortex episodes show <scope.json> <database> <episode-file> <episode_id>
       cortex episodes forget <scope.json> <database> <episode-file> <episode_id>
`;

const VERBS = ['record', 'list', 'show', 'forget'] as const;
const MAX_INPUT_BYTES = 64 * 1024;

async function readInput(): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_INPUT_BYTES) throw new CortexError('LIMIT_EXCEEDED');
    chunks.push(bytes);
  }
  return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
}

async function run(verb: typeof VERBS[number], scopePath: string, database: string, file: string, id: string) {
  const identity = loadIdentity(scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = verb === 'record' ? await readInput() : undefined;
  // The shape and the limits are checked before anything is opened.
  const checked = verb === 'record' ? checkEpisode(input) : undefined;
  if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  // Read-only: this command writes nothing but the episode file.
  const main = new Store(database, true);
  try {
    // A refused episode creates no file. With a file there, the store refuses it after taking out the withdrawn ones.
    if (checked && !existsSync(file)) refuseWithdrawn(main, scope.namespace, checked.key, checked.episode);
    const episodes = new EpisodeStore(file, {mainPath: database, main, create: verb === 'record'});
    try {
      if (verb === 'record') return episodes.record(scope, input);
      if (verb === 'list') return {episodes: episodes.list(scope)};
      if (verb === 'show') return {episode: episodes.show(scope, id)};
      episodes.forget(scope, id);
      return {forgotten: id};
    } finally {
      episodes.close();
    }
  } finally {
    for (const warning of main.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    main.close();
  }
}

export async function runEpisodes(argv: string[]) {
  const [name, ...rest] = argv;
  const verb = VERBS.find(value => value === name);
  if (!verb || rest.length !== (verb === 'show' || verb === 'forget' ? 4 : 3) || rest.some(value => !value || value.startsWith('--'))) {
    process.stderr.write(EPISODES_USAGE);
    process.exitCode = 2;
    return;
  }
  const [scopePath, database, file, id = ''] = rest;
  try {
    process.stdout.write(JSON.stringify({schema_version: 1, ...await run(verb, scopePath, database, file, id)}) + '\n');
  } catch (error) {
    if (!(error instanceof WithdrawnBefore)) throw error;
    process.stderr.write(JSON.stringify({error: error.code, detail: error.detail, record_ids: error.recordIds}) + '\n');
    process.exitCode = 1;
  }
}

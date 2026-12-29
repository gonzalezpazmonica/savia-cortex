// SC-025: `cortex sources <register|link|list|show> <scope.json> <database>`, with the input as JSON on standard input.
// `list` and `show` open the database for reading.
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { parseSourceWrite, runSources, SOURCE_OPERATIONS } from './sources.ts';
import { Store } from './store.ts';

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

export async function sourcesCommand(args: string[]): Promise<void> {
  const [verb, configPath, databasePath, ...rest] = args;
  const operation = SOURCE_OPERATIONS.find(name => name === verb);
  if (!operation || !configPath || !databasePath || rest.length > 0) {
    process.stderr.write(`Usage: cortex sources <${SOURCE_OPERATIONS.join('|')}> <scope.json> <database>\n`);
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const input = await readInput();
  // A write is checked before the database is opened.
  if (operation === 'register' || operation === 'link') parseSourceWrite(operation, input);
  const store = new Store(databasePath, operation === 'list' || operation === 'show');
  try {
    let reply: object;
    try {
      reply = runSources(store, identity.scope, operation, input);
    } finally {
      for (const warning of store.warnings) process.stderr.write(JSON.stringify(warning) + '\n');
    }
    process.stdout.write(JSON.stringify(reply) + '\n');
  } finally {
    store.close();
  }
}

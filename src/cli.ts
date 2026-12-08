import { isExpired, loadIdentity } from './identity.ts';
import { CortexError, MAX_BUNDLE_BYTES, Store } from './store.ts';

const operations = ['observe', 'search', 'revoke', 'export', 'restore'] as const;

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

async function main() {
  process.umask(0o077);
  const args = process.argv.slice(2);
  const [operation, configPath, databasePath] = args;
  const command = operations.find(value => value === operation);
  if (args.length !== 3 || !command || !configPath || !databasePath) {
    process.stderr.write('Usage: cortex <observe|search|revoke|export|restore> <scope.json> <database>\n');
    process.exitCode = 2;
    return;
  }
  const identity = loadIdentity(configPath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  const {scope} = identity;
  const input = await readInput();
  const store = new Store(databasePath);
  try {
    process.stdout.write(JSON.stringify(store.execute(scope, command, input)) + '\n');
  } finally {
    store.close();
  }
}

main().catch(error => {
  const code = error instanceof CortexError ? error.code :
    error instanceof SyntaxError || error instanceof TypeError ? 'INVALID_INPUT' : 'UNAVAILABLE';
  const detail = error instanceof CortexError ? error.detail : undefined;
  process.stderr.write(JSON.stringify(detail === undefined ? {error: code} : {error: code, detail}) + '\n');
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

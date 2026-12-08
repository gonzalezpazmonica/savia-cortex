// Test helper for tests/mcp_real_client.test.ts. Runs src/mcp.ts unchanged and copies
// every byte of its stdout to a log file (and its stdin to <log>.in) while passing it on to the client, so a test
// can check what the server really wrote even when the client tolerates stray lines.
// Usage: node --experimental-strip-types tests/mcp_tee_server.ts <log> <scope> <database>
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [log, scopePath, database] = process.argv.slice(2);
const entry = fileURLToPath(new URL('../src/mcp.ts', import.meta.url));
const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', entry, scopePath!, database!],
  {stdio: ['pipe', 'pipe', 'inherit']});
const tee = createWriteStream(log!);
const teeIn = createWriteStream(`${log}.in`);
process.stdin.on('data', chunk => teeIn.write(chunk));
process.stdin.pipe(child.stdin);
child.stdout.on('data', chunk => { tee.write(chunk); process.stdout.write(chunk); });
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => child.kill(signal));
child.once('exit', code => teeIn.end(() => tee.end(() => process.exit(code ?? 1))));

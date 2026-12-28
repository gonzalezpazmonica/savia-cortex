// Preloaded by `npm test` (--import): every test process gets a home of its own under a temporary
// directory removed on exit, with its state inside. A child that inherits only HOME, as a server
// started by an SDK client does, lands in that same state, never in the one of whoever runs the suite.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './sdk_hang.ts';

const home = mkdtempSync(join(tmpdir(), 'cortex-test-home-'));
process.on('exit', () => rmSync(home, {recursive: true, force: true}));
process.env.HOME = home;
process.env.XDG_STATE_HOME = join(home, '.local', 'state');
if (process.env.CORTEX_STATE_DIR === undefined) {
  process.env.CORTEX_STATE_DIR = join(process.env.XDG_STATE_HOME, 'savia-cortex');
  mkdirSync(process.env.CORTEX_STATE_DIR, {recursive: true, mode: 0o700});
}
// A call deadline is a clock too: servers get the longest one the product accepts. The tests that
// check the deadline set their own.
process.env.CORTEX_MCP_DEADLINE_MS ??= '60000';

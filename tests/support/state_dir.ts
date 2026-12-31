// Preloaded by `npm test` (--import): every test process gets a home of its own under a temporary directory
// removed on exit, with its state (withdrawal key and mirrors) inside. A child that inherits only HOME, as a
// server started by an SDK client does, lands in that same home, never in the one of whoever runs the suite. A
// CORTEX_STATE_DIR of the caller is kept only if it is under the temporary directory: then all the test files share
// it. Without one, the process of each test file, which loads this for itself, has a state directory of its own.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import './sdk_hang.ts';

const {env} = process;
const isPrivate = (dir: string | undefined) => Boolean(dir) && resolve(dir!).startsWith(resolve(tmpdir()) + sep);

const home = mkdtempSync(join(tmpdir(), 'cortex-test-home-'));
process.on('exit', () => rmSync(home, {recursive: true, force: true}));
env.HOME = home;
env.XDG_STATE_HOME = join(home, '.local', 'state');
if (!isPrivate(env.CORTEX_STATE_DIR)) {
  // Not the default directory of that home, which Cortex refuses in a test whatever the home is: that one leads here,
  // for the children that inherit HOME alone.
  env.CORTEX_STATE_DIR = join(home, 'state');
  mkdirSync(env.CORTEX_STATE_DIR, {mode: 0o700});
  mkdirSync(env.XDG_STATE_HOME, {recursive: true});
  symlinkSync(env.CORTEX_STATE_DIR, join(env.XDG_STATE_HOME, 'savia-cortex'));
}
// A call deadline is a clock too: servers get the longest one the product accepts. The tests that
// check the deadline set their own.
env.CORTEX_MCP_DEADLINE_MS ??= '60000';
// What each process started from here loads first, after what the caller asks of Node.
const cheap = `--import=${new URL('./cheap_start.mjs', import.meta.url).href}`;
if (!env.NODE_OPTIONS?.includes(cheap)) env.NODE_OPTIONS = [env.NODE_OPTIONS, cheap].filter(Boolean).join(' ');

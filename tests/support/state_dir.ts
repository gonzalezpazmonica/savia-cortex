// Preloaded by `npm test` (--import): the tests keep their state (withdrawal key and mirrors) under a private
// temporary directory that is removed on exit, never in the directory of the person who runs them. A
// CORTEX_STATE_DIR of the caller is kept only if it is under the temporary directory. HOME is private too: an
// MCP client starts its server with HOME and without CORTEX_STATE_DIR. The process of each test file loads
// this again and finds both already set by the runner.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const {env} = process;
const isPrivate = (dir: string | undefined) => Boolean(dir) && resolve(dir!).startsWith(resolve(tmpdir()) + sep);

if (!isPrivate(env.XDG_STATE_HOME)) delete env.XDG_STATE_HOME;
if (!isPrivate(env.CORTEX_STATE_DIR) || !isPrivate(env.HOME)) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-test-state-'));
  process.on('exit', () => rmSync(dir, {recursive: true, force: true}));
  if (!isPrivate(env.CORTEX_STATE_DIR)) env.CORTEX_STATE_DIR = join(dir, 'state');
  if (!isPrivate(env.HOME)) {
    env.HOME = join(dir, 'home');
    mkdirSync(env.HOME);
  }
}

// Preloaded by `npm test` (--import): every test process writes its withdrawal mirror under a
// private temporary directory that is removed on exit, never under the real home.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import './sdk_hang.ts';

if (process.env.CORTEX_STATE_DIR === undefined) {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-test-state-'));
  process.env.CORTEX_STATE_DIR = dir;
  process.on('exit', () => rmSync(dir, {recursive: true, force: true}));
}

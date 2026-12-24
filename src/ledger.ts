// Append-only JSON line files kept beside a database and mirrored under a state directory: the
// withdrawal ledger (src/store.ts) and the record of proposal decisions (src/proposal_store.ts).
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { CortexError } from './errors.ts';

const APPEND_NO_FOLLOW = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

// The path with its links followed; of a file that does not exist yet, those of its directory.
export function realPathOf(path: string): string {
  const real = resolve(path);
  try { return realpathSync(real); } catch {
    try { return join(realpathSync(dirname(real)), basename(real)); } catch { return real; }
  }
}

// The second copy, outside the database's own directory: CORTEX_STATE_DIR, else $XDG_STATE_HOME or
// ~/.local/state, then savia-cortex/<kind>/<sha256 of the absolute path>.jsonl.
export function mirrorPath(kind: string, database: string): string {
  // XDG spec: a relative XDG_STATE_HOME is invalid and must be ignored.
  const xdg = process.env.XDG_STATE_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state');
  const state = process.env.CORTEX_STATE_DIR || join(base, 'savia-cortex');
  const key = createHash('sha256').update(realPathOf(database)).digest('hex');
  return join(state, kind, key + '.jsonl');
}

// O_NOFOLLOW and the link count: a file replaced by a link, symbolic or hard, must not make the
// caller write into the other file. The count is read from the descriptor that would be written.
export function appendLines(file: string, entries: object[], linked: string) {
  mkdirSync(join(file, '..'), {recursive: true, mode: 0o700});
  const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
  // A last line that lost its line feed would swallow the first entry appended to it.
  const open = text !== '' && existsSync(file) && /[^\n]$/.test(readFileSync(file, 'utf8'));
  const fd = openSync(file, APPEND_NO_FOLLOW, 0o600);
  try {
    if (fstatSync(fd).nlink !== 1) throw new CortexError('UNAVAILABLE', linked);
    appendFileSync(fd, (open ? '\n' : '') + text);
  } finally {
    closeSync(fd);
  }
}

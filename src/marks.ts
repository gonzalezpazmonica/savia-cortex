// SC-014: what lets the store recognise a withdrawn text without keeping it. A mark is HMAC-SHA-256 over
// namespace and normalised text under a random key of this instance. The key lives in a file of its owner
// under the state directory, never inside the database, the ledger or a bundle.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

// The state directory of the database in use, when a command uses two (SC-006 annex A6).
let chosen: string | undefined;
export function withStateDir<T>(directory: string, use: () => T): T {
  const before = chosen;
  chosen = directory;
  try { return use(); } finally { chosen = before; }
}

function defaultStateDir(): string {
  // XDG spec: a relative XDG_STATE_HOME is invalid and must be ignored.
  const xdg = process.env.XDG_STATE_HOME;
  const base = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state');
  return join(base, 'savia-cortex');
}

// `node --test` sets NODE_TEST_CONTEXT and what a test starts inherits it. A test that begins without a state
// directory of its own never gets to the one of the person: it stops at the first use, before opening anything.
const usesDefault = () => {
  const named = chosen ?? process.env.CORTEX_STATE_DIR;
  return !named || resolve(named) === resolve(defaultStateDir());
};
const refused = Boolean(process.env.NODE_TEST_CONTEXT) && usesDefault();

export function stateDir(): string {
  if (refused && usesDefault()) {
    const message = 'CORTEX_STATE_DIR is not set to a temporary directory: this test would use your real Cortex ' +
      'state. Set it to one. In the Cortex repository, run `npm test` or add ' +
      '`--import ./tests/support/state_dir.ts` before `--test`.';
    // The command line answers UNAVAILABLE and nothing else: the reason goes to stderr too.
    console.error(message);
    throw new Error(message);
  }
  return chosen ?? (process.env.CORTEX_STATE_DIR || defaultStateDir());
}

// `name`: the withdrawal key, or the one `cortex import` seals with what it left out (SC-025 annex A1).
const keyFile = (name = 'withdrawal.key') => join(stateDir(), name);

// A keyring: one key per line. The first one makes new marks; the others are there to recognise marks made
// by another instance, whose key the operator appended.
export type Keyring = {status: 'ok'; keys: Map<string, Buffer>; current: string} | {status: 'absent' | 'unreadable'};

export const MARK = /^[0-9a-f]{16}:[0-9a-f]{64}$/;

const hmac = (key: Buffer, value: string) => createHmac('sha256', key).update(value).digest('hex');
const idOf = (key: Buffer) => hmac(key, 'cortex withdrawal key id').slice(0, 16);

export function readKeyring(name = 'withdrawal.key'): Keyring {
  // Outside the `try`: the refusal of stateDir() is not a key that cannot be read.
  const file = keyFile(name);
  let content: string;
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      // A key that others can read protects nothing: it is refused, not tightened.
      if (!stat.isFile() || (stat.mode & 0o077) !== 0) return {status: 'unreadable'};
      content = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    const {code} = error as NodeJS.ErrnoException;
    return {status: code === 'ENOENT' || code === 'ENOTDIR' ? 'absent' : 'unreadable'};
  }
  const found = content.split('\n').map(line => line.trim()).filter(Boolean);
  if (found.length === 0 || found.some(line => !/^[0-9a-f]{64}$/.test(line))) return {status: 'unreadable'};
  const keys = new Map(found.map(line => {
    const key = Buffer.from(line, 'hex');
    return [idOf(key), key];
  }));
  return {status: 'ok', keys, current: keys.keys().next().value!};
}

// Creates the key file unless there is one. It is on disk before any mark made with it: a mark whose key
// was lost in a crash would stop every later write. Two processes that create it at once end with one key.
export function createKeyring(name = 'withdrawal.key'): Keyring {
  const file = keyFile(name);
  const draft = `${file}.${randomUUID()}`;
  try {
    mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    const fd = openSync(draft, 'wx', 0o600);
    try {
      writeSync(fd, randomBytes(32).toString('hex') + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(draft, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      unlinkSync(draft);
    }
    const directory = openSync(dirname(file), constants.O_RDONLY);
    try { fsyncSync(directory); } finally { closeSync(directory); }
  } catch {
    // Read back below: what counts is what a later command will find.
  }
  return readKeyring(name);
}

// Adds keys of another instance after those of this one, whose first key goes on making the marks. Whole or not at all.
export function addKeys(wanted: Map<string, Buffer>): Keyring {
  let ring = readKeyring();
  if (ring.status === 'absent') ring = createKeyring();
  if (ring.status !== 'ok') return ring;
  const held = ring.keys;
  const missing = [...wanted].filter(([id]) => !held.has(id)).map(([, key]) => key);
  if (missing.length === 0) return ring;
  const file = realpathSync(keyFile());
  const draft = `${file}.${randomUUID()}`;
  const fd = openSync(draft, 'wx', 0o600);
  try {
    try {
      writeSync(fd, [...held.values(), ...missing].map(key => key.toString('hex') + '\n').join(''));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(draft, file);
  } catch (error) {
    try { unlinkSync(draft); } catch { /* not there */ }
    throw error;
  }
  const directory = openSync(dirname(file), constants.O_RDONLY);
  try { fsyncSync(directory); } finally { closeSync(directory); }
  return readKeyring();
}

// Unicode NFC, each run of white space one space, ends trimmed, lower case independent of locale.
export function normalise(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim().toLowerCase().normalize('NFC');
}

// Two texts are the same note when they differ only in how the characters are encoded; they are similar when
// they differ only in spaces, capitals or accents. The tilde of «ñ» is a letter and is kept.
export const loose = (text: string) => normalise(text).normalize('NFD').replace(/(?<!n)\u0303|(?!\u0303)\p{M}/gu, '').normalize('NFC');

// A text without the labels that some programs write inside it: `[decision]`, `#rule`, `project=alfa`. Only to say
// that two notes look alike: nothing is decided or stored by it.
export function unlabelled(text: string): string {
  const bare = text.replace(/\[[^\[\]\n]{1,128}\]|(?<!\S)#[\p{L}\p{N}][^\s#]*|(?<!\S)(?:kind|type|project|tipo|proyecto)[=:]\s?\S+/giu, ' ')
    .replace(/\s+/gu, ' ').trim();
  return bare === '' ? text : bare;
}

export function markOf(keyId: string, key: Buffer, namespace: string, text: string): string {
  return `${keyId}:${hmac(key, JSON.stringify([namespace, normalise(text)]))}`;
}

// The words of a text as `normalise` leaves them, line by line.
export const normalisedLines = (text: string) => text.split('\n').map(line => normalise(line).split(' ').filter(Boolean));

// The marks, as `markOf` makes them, of stretches of a text: each call goes from the word `from` while `more`, and gives the
// mark of every stretch that ends where `wanted`. Whatever punctuation touches a stretch at its ends is also left out, and a
// full stop put in its place. HMAC is written out (RFC 2104, a key shorter than the block) because a hash can be copied and
// carried on from there: with `createHmac` each stretch would be read again from its start.
export function markStretches(keyId: string, key: Buffer, namespace: string, words: string[], each: (mark: string) => void) {
  const pad = (byte: number) => Uint8Array.from({length: 64}, (_, i) => (key[i] ?? 0) ^ byte);
  const inner = createHash('sha256').update(pad(0x36)).update(`[${JSON.stringify(namespace)},"`);
  const outer = createHash('sha256').update(pad(0x5c));
  const written = (piece: string) => JSON.stringify(piece).slice(1, -1);
  const cut = words.map(word => {
    const from = /^[^\p{L}\p{N}]*/u.exec(word)![0].length;
    return {from, to: from === word.length ? from : word.length - /[^\p{L}\p{N}]*$/u.exec(word)![0].length};
  });
  return (from: number, more: (at: number) => boolean, wanted: (at: number) => boolean = () => true) => {
    if (from >= words.length) return;
    for (const skip of new Set([0, cut[from].from])) {
      const read = inner.copy();
      for (let at = from; at < words.length && more(at); at++) {
        const [space, start] = at === from ? ['', skip] : [' ', 0];
        if (wanted(at)) {
          const bare = words[at].slice(start, cut[at].to);
          for (const end of new Set([words[at].slice(start), bare, bare && `${bare}.`])) {
            if (end === '') continue;
            each(`${keyId}:${outer.copy().update(read.copy().update(`${space}${written(end)}"]`).digest()).digest('hex')}`);
          }
        }
        read.update(space + written(words[at].slice(start)));
      }
    }
  };
}

// SC-014 rule 7: the keyed form of the payload hash a receipt keeps. It is made from the unkeyed hash, so
// a replay can still be compared once the text is gone.
export function keyedHash(keyId: string, key: Buffer, hash: string): string {
  return `h:${keyId}:${hmac(key, hash)}`;
}

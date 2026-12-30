// The withdrawal ledger, its mirror and what they decide: which ids a database must hide although it still holds
// them, the watermark a reply reports, and the marks that recognise a withdrawn text (SC-007 A5, SC-014).
//
// `Ledger` is the state one store keeps about its ledger files. Every function takes it and, when it reads or
// writes the database, the connection.
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import * as claims from './claims.ts';
import { CortexError } from './errors.ts';
import * as history from './history.ts';
import { createKeyring, type Keyring, MARK, markOf, markStretches, normalisedLines, readKeyring, stateDir } from './marks.ts';
import { object } from './schema.ts';

// Says which write is putting lines into the ledgers and how long they were before it (SC-014 rule 8).
const IN_FLIGHT = '.withdrawing';
// A new file each time: whatever was at that path, a link included, is left as it was.
const CREATE_NEW = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;
// The start of a ledger line cut before it got to name a record.
const CUT_BEFORE_ID = /^\{"namespace":"(?:[^"\\]|\\.)*(?:",?"?i?d?"?:?"?)?$/;
const namesNothing = (line: string) => '{"namespace":"'.startsWith(line) || CUT_BEFORE_ID.test(line);
// A ledger line cut short that still reaches the end of its record id.
const CUT_AFTER_ID = /^\{"namespace":"(?:[^"\\]|\\.)*","id":"(?:[^"\\]|\\.)*"/;
const APPEND_NO_FOLLOW = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW;

// One line of the withdrawal ledger. `mark` (SC-014) recognises the erased text; older lines have none.
// `superseded_by` (SC-008 annex A3) says that a correction replaced the note: it is not a withdrawal and has no
// mark. It is there to recognise a database from before the correction. A later line without it is a withdrawal.
// `mark_namespace` (SC-006 annex A6): the mark came from another database that was joined to this one, and was made with
// the name of that namespace.
// `reinstated_from` (SC-008 annex A6) says that the note came back when the union that replaced it was undone. Of the lines
// that are not a withdrawal the last one counts; a program that does not know it takes it for one, which hides more.
export type Entry = {namespace: string; id: string; mark?: string; mark_namespace?: string; superseded_by?: string;
  reinstated_from?: string};
// A mark, the withdrawn note it is of and the namespace it was made for. `own` when this database made it: a line that
// came from another one names a `mark_namespace`.
export type Mark = {id: string; mark: string; namespace: string; own: boolean};
// `withdrawn_ids`: the notes that a withdrawal took with the one it was asked for, by undoing a union (SC-008 annex A6).
export type StoreWarning = {warning: string; detail?: string; record_ids?: string[]; withdrawn_ids?: string[]};

const MAX_WARNED_IDS = 100;

export type Ledger = {
  // The database file; the sibling ledger is beside it.
  readonly path: string;
  // The ledger files that were on disk before this store opened the database (SC-007 A5 rule 10).
  readonly before: string[];
  // What the command has to tell the operator besides its reply.
  readonly warnings: StoreWarning[];
  // Parsed ledger files, kept while the file does not change: a command parses each one once.
  readonly parsed: Map<string, {stamp: string; entries: Entry[]; broken: string[]; unfinished: string[]}>;
  // Test seam (SC-014 criterion 10): a ledger file is being parsed.
  readonly onParse?: (file: string) => void;
  // Set when a write to the mirror was refused because the mirror is a link.
  mirrorLinked: boolean;
  // Ids withdrawn inside the open transaction; written to the side ledger just before COMMIT.
  pending: Entry[];
  // Notes replaced inside the open transaction; written after COMMIT.
  superseded: Entry[];
  // The marks of one namespace in both ledgers, for the open transaction.
  marks?: {namespace: string; held: Mark[]; within?: {text: string; found: string[]}};
  // What the files said of one namespace the last time, while neither changes.
  said?: {files: Entry[][]; namespace: string; named: Named};
  announced: boolean;
  warnedByLedger: boolean;
  warnedDamaged: boolean;
};

export function openLedger(path: string, onParse?: (file: string) => void): Ledger {
  return {path, before: ledgerPaths(path).filter(file => onDisk(file)), warnings: [], parsed: new Map(), onParse,
    mirrorLinked: false, pending: [], superseded: [], announced: false, warnedByLedger: false, warnedDamaged: false};
}

// Which process a number stands for: the system gives the numbers out again. The boot and the tick it
// started in; undefined when it is gone, dead and not reaped yet, or this system does not say (no /proc).
function processBirth(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The name, in parentheses, may hold anything; the fields after it do not.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    if (fields[0] === 'Z' || fields[0] === 'X') return undefined;
    return `${readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()}:${fields[19]}`;
  } catch {
    return undefined;
  }
}
const entryKey = (entry: Entry) => JSON.stringify([entry.namespace, entry.id]);
// One note may have a mark of its own and those of the databases that were joined: each of these is a line to keep.
const lineKey = (entry: Entry) => entry.mark_namespace === undefined ? entryKey(entry) :
  JSON.stringify([entry.namespace, entry.id, entry.mark, entry.mark_namespace]);
const sameLine = (a: Entry, b: Entry) => a.superseded_by === b.superseded_by && a.reinstated_from === b.reinstated_from;
// How much a line says of its record: that it was replaced, that it was withdrawn, or also by which mark its text
// is recognised.
const weight = (entry: Entry) => entry.superseded_by !== undefined || entry.reinstated_from !== undefined ? 1 :
  entry.mark === undefined ? 2 : 3;

// SC-007 A5 rule 9: `<n>:<sha256>` over the first n distinct withdrawn ids, in ledger order.
export const WATERMARK = /^(0|[1-9]\d{0,8}):[0-9a-f]{64}$/;

export function watermarkOf(ids: string[]): string {
  return `${ids.length}:${createHash('sha256').update(ids.map(id => id + '\n').join('')).digest('hex')}`;
}

export function reaches(ids: string[], mark: string): boolean {
  const count = Number(mark.split(':')[0]);
  return ids.length >= count && watermarkOf(ids.slice(0, count)) === mark;
}

// Why the gate of rule 11 (and the replies of rule 9) fail, and what the operator does about it.
export const RECOVERY = {
  WITHDRAWAL_LEDGER_MISSING: 'there is no withdrawal ledger for this target. Copy the current ledger of the source ' +
    'instance to <database>.withdrawn and run restore again',
  WITHDRAWAL_LEDGER_UNREADABLE: 'the withdrawal ledger or its mirror cannot be read or has a malformed line. ' +
    'Replace the file with a good copy of the current ledger of the source instance. Do not delete the malformed ' +
    'line if the database may be an older copy (one put back from before a withdrawal): it does not know what ' +
    'was withdrawn since, so that text would be served again. Without a good copy of the ledger: if the line still ' +
    'shows a whole record id, note it, delete the line and run revoke on that id before any other command; if it ' +
    'shows none, keep the line and do not use that database. Only on a database known to be current, delete the ' +
    'line from <database>.withdrawn (or from the mirror) and run the command again: opening the database adds ' +
    'back what it knows. A line added back from the database carries no mark, so its text is not recognised if ' +
    'it is saved again',
  WITHDRAWAL_WATERMARK_MISSING: 'set CORTEX_WITHDRAWAL_WATERMARK to the latest watermark you retained, ' +
    'as reported by revoke, withdraw or export',
  WITHDRAWAL_WATERMARK_INVALID: 'CORTEX_WITHDRAWAL_WATERMARK is not of the form <count>:<64 lowercase hex digits>. ' +
    'Copy the watermark exactly as revoke, withdraw or export reported it',
  WITHDRAWAL_LEDGER_STALE: 'the ledger does not match the required watermark, or the one this bundle carries: ' +
    'it is older, names other ids or holds the same ids in another order. Copy the current ledger of the source ' +
    'to <database>.withdrawn. For a new watermark, run export on the instance that holds the database and that ' +
    'ledger, retain the watermark it reports and carry that same ledger file to the target. Do not use an older watermark',
} as const;

export function gateError(code: keyof typeof RECOVERY): CortexError {
  return new CortexError('UNAVAILABLE', `${code}: ${RECOVERY[code]}`);
}

// SC-014 rule 6: what happened to the key, that nothing was lost, and what to do. No path, no text.
const WHERE = 'withdrawal.key in the state directory (CORTEX_STATE_DIR, else ~/.local/state/savia-cortex)';
export const SKIP_ADVICE = ' To write without the check, only for one command, add --skip-withdrawal-check';
const KEY_PROBLEMS = {
  WITHDRAWAL_KEY_MISSING: `the withdrawal ledger holds marks of withdrawn text and there is no ${WHERE}. ` +
    'Nothing was written and nothing was lost: notes and withdrawals are as they were. Copy the key file of the ' +
    'instance that withdrew them to that place (owner only, chmod 600) and run the command again.' + SKIP_ADVICE,
  WITHDRAWAL_KEY_UNREADABLE: `${WHERE} cannot be used: it is open to others, is not a file of 64 hex digits per ` +
    'line or cannot be read. Nothing was written and nothing was lost. Repair it (chmod 600, or put back a good ' +
    'copy) and run the command again.' + SKIP_ADVICE,
  WITHDRAWAL_KEY_CHANGED: `${WHERE} did not make some marks of this ledger: it was replaced, or the ledger comes ` +
    'from another instance. Nothing was written and nothing was lost. Append the line of the other key to that ' +
    'file, keeping the lines it has, and run the command again.' + SKIP_ADVICE,
} as const;

export function keyError(code: keyof typeof KEY_PROBLEMS): CortexError {
  return new CortexError('UNAVAILABLE', `${code}: ${KEY_PROBLEMS[code]}`);
}

// A reader must not take the lines of a write that has not committed yet for those of a database older
// than its ledger. Best effort: without this note a reader hides those records a moment early.
function announceWrite(ledger: Ledger) {
  if (ledger.announced || ledgerPaths(ledger.path).length === 0) return;
  const sizes = ledgerPaths(ledger.path).map(file => { try { return statSync(file).size; } catch { return 0; } });
  try {
    try { unlinkSync(ledger.path + IN_FLIGHT); } catch { /* none left over */ }
    const fd = openSync(ledger.path + IN_FLIGHT, CREATE_NEW, 0o600);
    const note = {pid: process.pid, born: processBirth(process.pid), sizes};
    try { writeFileSync(fd, JSON.stringify(note)); } finally { closeSync(fd); }
    ledger.announced = true;
  } catch { /* see above */ }
}

export function settleAnnounced(ledger: Ledger) {
  if (!ledger.announced) return;
  ledger.announced = false;
  try { unlinkSync(ledger.path + IN_FLIGHT); } catch { /* a note of a dead or finished write is ignored */ }
}

// The sizes the ledgers had before the write in progress, if the process that noted it is still that
// process and alive. A note that cannot be shown to be of a live write is a leftover of one that failed:
// its lines count, so a doubt hides and never shows.
export function writeInProgress(ledger: Ledger): number[] | undefined {
  try {
    const {pid, born, sizes} = object(JSON.parse(readFileSync(ledger.path + IN_FLIGHT, 'utf8')));
    if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || !Array.isArray(sizes)) return undefined;
    // A note with the number of this process that this store did not write is a leftover.
    if (pid === process.pid && !ledger.announced) return undefined;
    if (typeof born !== 'string' || processBirth(pid as number) !== born) return undefined;
    return sizes.map(Number);
  } catch {
    return undefined;
  }
}

// Durable withdrawal ledger: append-only JSON lines {namespace,id}, kept in two places: next to the
// database (<database>.withdrawn) and mirrored under a state directory outside the database's own
// directory (CORTEX_STATE_DIR, else $XDG_STATE_HOME or ~/.local/state, then savia-cortex/withdrawn/
// <sha256 of the absolute path>.jsonl). A bundle exported before a withdrawal still carries the text;
// restore consults both so the text does not come back (rule 5). Both are written before COMMIT, so a
// failed write rolls the withdrawal back; the only residue of a failed COMMIT is a tombstone that
// over-redacts. On open each file is completed from the others and from the base, so losing the base
// together with its sibling ledger (rm a.db*) is covered by the mirror. On another machine the operator
// carries the ledger, and restore fails closed without it (SC-007 A5, see `gate`). An in-memory base has
// no location, so no ledger, and cannot be a restore target.
export function ledgerPaths(path: string): string[] {
  if (path === '' || path === ':memory:') return [];
  let real = resolve(path);
  try { real = realpathSync(real); } catch {
    try { real = join(realpathSync(dirname(real)), basename(real)); } catch { /* keep the resolved path */ }
  }
  const key = createHash('sha256').update(real).digest('hex');
  return [path + '.withdrawn', join(stateDir(), 'withdrawn', key + '.jsonl')];
}

// The sibling ledger (first) is required; the state-dir mirror (second) is best effort: without a
// writable state directory the Store still opens and withdraws, and only the protection against
// losing the base and its sibling ledger together is absent.
function isMirror(ledger: Ledger, file: string) { return file !== ledger.path + '.withdrawn'; }

function cachedLedger(ledger: Ledger, file: string) {
  const {ino, size, mtimeNs, ctimeNs} = statSync(file, {bigint: true});
  const stamp = `${ino}:${size}:${mtimeNs}:${ctimeNs}`;
  let cached = ledger.parsed.get(file);
  if (cached?.stamp !== stamp) {
    ledger.onParse?.(file);
    cached = {stamp, ...parseLedger(readFileSync(file, 'utf8'))};
    ledger.parsed.set(file, cached);
  }
  return cached;
}

function readLedger(ledger: Ledger, file: string, strict: boolean): Entry[] {
  let cached;
  try {
    cached = cachedLedger(ledger, file);
  } catch (error) {
    // Strict readers (restore) fail closed with the contract's error, not a raw EACCES/EISDIR.
    if (strict) throw new CortexError('UNAVAILABLE');
    throw error;
  }
  if (strict && cached.broken.length > 0) throw new CortexError('UNAVAILABLE');
  return cached.entries;
}

// The lines that can be read, and those that could not be read whole. `unfinished` are the broken ones that the next
// line does not complete. Only the whole line of a correction completes one: every open for writing adds the lines
// that a ledger lacks (`syncLedgers`) before anything else is written, so a correction right after its own start is
// that write done again. A withdrawal cut short is not told apart that way, and stays unfinished.
function parseLedger(content: string): {entries: Entry[]; broken: string[]; unfinished: string[]} {
  const entries: Entry[] = [];
  const broken: string[] = [];
  const unfinished: string[] = [];
  let cut: string | undefined;
  for (const line of content.split('\n')) {
    if (!line) continue;
    const before = cut;
    cut = undefined;
    const known = broken.length;
    let completes = false;
    try {
      const {namespace, id, mark, mark_namespace, superseded_by, reinstated_from} = object(JSON.parse(line));
      const marked = typeof mark === 'string' && MARK.test(mark) && (mark_namespace === undefined || typeof mark_namespace === 'string');
      const named = typeof namespace === 'string' && typeof id === 'string';
      // In doubt it is a withdrawal, which hides more.
      const replaced = typeof superseded_by === 'string' && mark === undefined;
      const back = typeof reinstated_from === 'string' && mark === undefined && superseded_by === undefined;
      const from = marked && typeof mark_namespace === 'string' ? {mark_namespace} : {};
      if (named) {
        entries.push({namespace, id, ...(marked ? {mark} : {}), ...from, ...(replaced ? {superseded_by} : {}),
          ...(back ? {reinstated_from} : {})});
      }
      if (!named || (mark !== undefined && !marked)) broken.push(line);
      completes = named && replaced && before !== undefined && !namesNothing(before) && line.startsWith(before);
    } catch {
      broken.push(line);
    }
    if (before !== undefined && !completes) unfinished.push(before);
    if (broken.length > known) cut = line;
  }
  if (cut !== undefined) unfinished.push(cut);
  return {entries, broken, unfinished};
}

// SC-014 (review r1): a line that cannot be read whole is not passed over in silence. It is tolerated, and
// said, only when a whole marked line of either file says the same: the same record, or for a line cut
// short past its id, one that starts with it; or when the next line completes it as a correction. Otherwise what it withdrew cannot be known: reads and
// writes of text stop. One exception lets reads go on, and be told: the start of a line that had not got to
// name a record, what a write leaves when it dies early (SC-007 A5).
export function checkDamage(ledger: Ledger, writing: boolean): void {
  const files = ledgerPaths(ledger.path).flatMap(file => {
    try { return existsSync(file) ? [cachedLedger(ledger, file)] : []; } catch {
      if (!isMirror(ledger, file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
      return [];
    }
  });
  const broken = files.flatMap(file => file.broken);
  if (broken.length === 0) return;
  const whole = files.flatMap(file => file.entries).filter(entry => entry.mark !== undefined);
  const keys = new Set(whole.map(entryKey));
  const lines = whole.map(entry => JSON.stringify(entry));
  // The line of a correction covers only what can be told apart from a withdrawal: cut past the start of its field.
  const replaced = files.flatMap(file => file.entries).filter(entry => entry.superseded_by !== undefined)
    .map(entry => JSON.stringify(entry));
  const held = (line: string) => {
    try {
      const {namespace, id} = object(JSON.parse(line));
      return typeof namespace === 'string' && typeof id === 'string' && keys.has(entryKey({namespace, id}));
    } catch {
      return CUT_AFTER_ID.test(line) && (lines.some(full => full.startsWith(line)) ||
        (/^,"s/.test(line.replace(CUT_AFTER_ID, '')) && replaced.some(full => full.startsWith(line))));
    }
  };
  const unheld = files.flatMap(file => file.unfinished).filter(line => !held(line));
  if (unheld.some(line => writing || !namesNothing(line))) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
  if (ledger.warnedDamaged) return;
  ledger.warnedDamaged = true;
  ledger.warnings.push({warning: 'WITHDRAWAL_LEDGER_DAMAGED', detail: 'the withdrawal ledger or its mirror has a ' +
    'malformed line. ' + (unheld.length === 0 ? 'Another whole line says the same. Until it is deleted nothing ' +
    'can be withdrawn or restored' : 'It does not say which record it was about, so a withdrawn record of an ' +
    'older database may be shown. Until it is repaired nothing can be saved, withdrawn or restored') +
    '. ' + RECOVERY.WITHDRAWAL_LEDGER_UNREADABLE});
}

function appendLedger(file: string, entries: Entry[]) {
  mkdirSync(join(file, '..'), {recursive: true, mode: 0o700});
  const text = entries.map(entry => JSON.stringify(entry) + '\n').join('');
  // A last line that lost its line feed would swallow the first entry appended to it.
  const open = text !== '' && existsSync(file) && /[^\n]$/.test(readFileSync(file, 'utf8'));
  // O_NOFOLLOW and the link count: a ledger replaced by a link, symbolic or hard, must not make the
  // store write into the other file. The count is read from the descriptor that would be written.
  const fd = openSync(file, APPEND_NO_FOLLOW, 0o600);
  try {
    if (fstatSync(fd).nlink !== 1) {
      throw new CortexError('UNAVAILABLE', 'WITHDRAWAL_LEDGER_LINKED: the withdrawal ledger has another ' +
        'hard link. Replace <database>.withdrawn with a plain copy of itself and run the command again');
    }
    appendFileSync(fd, (open ? '\n' : '') + text);
  } finally {
    closeSync(fd);
  }
}

// The mirror is best effort, so a failed write is not an error. A link there is reported: whoever
// set it up would otherwise believe there is still a second copy.
function mirrorFailed(ledger: Ledger, error: unknown) {
  const {code, detail} = error as {code?: string; detail?: string};
  if (code === 'ELOOP' || detail?.startsWith('WITHDRAWAL_LEDGER_LINKED:')) ledger.mirrorLinked = true;
}

export function syncLedgers(db: DatabaseSync, ledger: Ledger) {
  const files = ledgerPaths(ledger.path);
  if (files.length === 0) return;
  // What each file says of each id: its withdrawal, the line that says most of it, or else every time it was replaced and
  // came back, in order. All the files are written alike, so the one with more of those lines is the one that knows more.
  // The mark of a joined database is a line of its own, and names its note as withdrawn too.
  const named = new Set<string>();
  const add = (told: Map<string, Entry[]>, entry: Entry) => {
    const held = told.get(lineKey(entry));
    if (entry.mark_namespace !== undefined) named.add(entryKey(entry));
    if (held === undefined || weight(entry) > weight(held[0])) told.set(lineKey(entry), [entry]);
    else if (weight(entry) === 1 && weight(held[0]) === 1 && !held.some(line => sameLine(line, entry))) held.push(entry);
  };
  const per = files.map(file => {
    const have = new Map<string, Entry[]>();
    try {
      if (existsSync(file)) for (const entry of readLedger(ledger, file, false)) add(have, entry);
    } catch (error) { if (!isMirror(ledger, file)) throw error; }
    return have;
  });
  const known = new Map<string, Entry[]>();
  for (const have of per) {
    for (const [key, lines] of have) {
      const held = known.get(key);
      if (held === undefined || weight(lines[0]) > weight(held[0]) || (weight(lines[0]) === weight(held[0]) && lines.length > held.length)) {
        known.set(key, lines);
      }
    }
  }
  // SC-007 A5 rule 12: every record reads hide, also what derives from a withdrawn source and
  // has not been settled yet.
  // What a file already says stands: the database adds only the ids that none names. One of those that was replaced
  // and not withdrawn is the line of a correction cut before it was written, also when the note had come back before.
  for (const r of db.prepare(`SELECT namespace, id FROM records WHERE ${claims.WITHDRAWN_ROW}`).all()) {
    const entry = {namespace: String(r.namespace), id: String(r.id)};
    const lines = known.get(entryKey(entry));
    if (named.has(entryKey(entry)) || (lines !== undefined && lines.at(-1)!.reinstated_from === undefined)) continue;
    const by = !history.isReplaced(db, entry.namespace, entry.id) ? undefined :
      db.prepare('SELECT new_id FROM supersessions WHERE namespace=? AND old_id=?').get(entry.namespace, entry.id)?.new_id;
    const line = by === undefined ? entry : {...entry, superseded_by: String(by)};
    if (lines === undefined) known.set(entryKey(entry), [line]);
    // A database from before it came back still has it as replaced by the union: the ledger says that already.
    else if (by !== undefined && !lines.some(held => sameLine(held, line))) known.set(entryKey(entry), [...lines, line]);
  }
  for (const r of db.prepare('SELECT DISTINCT namespace FROM claim_refs WHERE derived_from IS NOT NULL').all()) {
    const namespace = String(r.namespace);
    for (const id of claims.derivedFromWithdrawn(db, namespace)) {
      if (!named.has(entryKey({namespace, id})) && !known.has(entryKey({namespace, id}))) known.set(entryKey({namespace, id}), [{namespace, id}]);
    }
  }
  files.forEach((file, i) => {
    const missing = [...known].flatMap(([key, lines]) => {
      const held = per[i].get(key);
      if (held === undefined || weight(held[0]) < weight(lines[0])) return lines;
      return weight(held[0]) > 1 ? [] : lines.filter(line => !held.some(other => sameLine(other, line)));
    });
    // The mirror is only created once something was withdrawn; the sibling ledger always exists.
    if (missing.length === 0 && (existsSync(file) || isMirror(ledger, file))) return;
    try { appendLedger(file, missing); } catch (error) {
      if (!isMirror(ledger, file)) throw error;
      mirrorFailed(ledger, error);
    }
  });
}

// Before the COMMIT of a correction: a ledger that would not take its line afterwards stops it now.
export function checkSuperseded(ledger: Ledger) {
  const [sibling] = ledgerPaths(ledger.path);
  if (ledger.superseded.length === 0 || sibling === undefined) return;
  if (existsSync(sibling)) strictLedger(ledger, sibling);
  appendLedger(sibling, []);
}

// After it: before, a cut would leave a reader without the old text and without the new one. The change stands
// whatever happens here, and the next command that opens the database to write adds a missing line (`syncLedgers`).
export function recordSuperseded(ledger: Ledger) {
  if (ledger.superseded.length === 0) return;
  for (const file of ledgerPaths(ledger.path)) {
    try { appendLedger(file, ledger.superseded); } catch (error) {
      if (isMirror(ledger, file)) mirrorFailed(ledger, error);
      else ledger.warnings.push({warning: 'CORRECTION_NOT_IN_LEDGER', detail: 'the correction was applied, but the ' +
        'ledger could not be written. The next command that writes completes it. Until then a database put back from ' +
        'before the correction would show the old text'});
    }
  }
}

export function recordWithdrawn(ledger: Ledger) {
  if (ledger.pending.length === 0) return;
  // A ledger restore would refuse takes nothing: the write fails before any file records it.
  const [sibling] = ledgerPaths(ledger.path);
  if (sibling !== undefined && existsSync(sibling)) strictLedger(ledger, sibling);
  announceWrite(ledger);
  for (const file of ledgerPaths(ledger.path)) {
    try { appendLedger(file, ledger.pending); } catch (error) {
      if (!isMirror(ledger, file)) throw error;
      mirrorFailed(ledger, error);
    }
  }
}

export function onDisk(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch (error) {
    const {code} = error as NodeJS.ErrnoException;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

// The entries of one ledger file; a file that cannot be read whole fails.
function strictLedger(ledger: Ledger, file: string): Entry[] {
  try {
    return readLedger(ledger, file, true);
  } catch {
    throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
  }
}

// Distinct ids of the namespace in one ledger file, in ledger order; a file that cannot be read whole fails.
export function ledgerIds(ledger: Ledger, file: string, namespace: string): string[] {
  return [...new Set(strictLedger(ledger, file).filter(entry => entry.namespace === namespace).map(entry => entry.id))];
}

// What these files say of the notes of the namespace: withdrawn, only replaced and by which one, or back in force from the
// union that is named. In doubt, withdrawn.
export type Named = {withdrawn: Set<string>; replaced: Map<string, string>; reinstated: Map<string, string>};
export function ledgerNames(ledger: Ledger, files: string[], namespace: string): Named {
  return standing(files.map(file => strictLedger(ledger, file)), namespace);
}

// Of what a file says of a note besides its withdrawal the last line counts, and of two files the one that says more.
function standing(files: Entry[][], namespace: string): Named {
  const named: Named = {withdrawn: new Set(), replaced: new Map(), reinstated: new Map()};
  const last = new Map<string, {entry: Entry; lines: number}>();
  for (const entries of files) {
    const here = new Map<string, {entry: Entry; lines: number}>();
    for (const entry of entries) {
      if (entry.namespace !== namespace) continue;
      if (weight(entry) > 1) { named.withdrawn.add(entry.id); continue; }
      const before = here.get(entry.id);
      if (before === undefined || !sameLine(before.entry, entry)) here.set(entry.id, {entry, lines: (before?.lines ?? 0) + 1});
    }
    for (const [id, said] of here) if (said.lines > (last.get(id)?.lines ?? 0)) last.set(id, said);
  }
  for (const [id, {entry}] of last) {
    if (named.withdrawn.has(id)) continue;
    if (entry.superseded_by !== undefined) named.replaced.set(id, entry.superseded_by);
    else named.reinstated.set(id, entry.reinstated_from!);
  }
  return named;
}

// Rule 9: the watermark a reply reports, from the sibling ledger (the file the operator carries). It is
// only reported when that ledger holds everything reads hide (rule 12). A base without a location
// has no ledger and no watermark in force: it reports the mark of what it hides, which no restore
// accepts without a ledger that reaches it.
export function currentWatermark(db: DatabaseSync, ledger: Ledger, namespace: string): string {
  const hidden = claims.hiddenIds(db, namespace);
  const [sibling] = ledgerPaths(ledger.path);
  if (sibling === undefined) return watermarkOf(hidden);
  // Read as the gate reads it, also for a namespace without records: skipping a malformed line would
  // report a shorter watermark than the one due.
  const entries = strictLedger(ledger, sibling);
  const ids = [...new Set(entries.filter(entry => entry.namespace === namespace).map(entry => entry.id))];
  const held = new Set(ids);
  if (hidden.some(id => !held.has(id))) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
  return watermarkOf(ids);
}

// Rule 12 inside a transaction: what is derived from a withdrawn source is hidden from now on, so it
// goes to the ledger before COMMIT even when the traversal bound leaves it to a later recomputation.
export function noteHidden(db: DatabaseSync, ledger: Ledger, namespace: string) {
  const [sibling] = ledgerPaths(ledger.path);
  if (sibling === undefined) return;
  const hidden = claims.derivedFromWithdrawn(db, namespace);
  if (hidden.size === 0) return;
  const held = new Set(existsSync(sibling) ?
    readLedger(ledger, sibling, false).filter(entry => entry.namespace === namespace).map(entry => entry.id) : []);
  for (const entry of ledger.pending) if (entry.namespace === namespace) held.add(entry.id);
  for (const id of hidden) if (!held.has(id)) ledger.pending.push(entry(db, ledger, namespace, id));
}

// Whether any line of either ledger carries a mark: then a key has existed and is not made anew.
function ledgersHoldMarks(ledger: Ledger): boolean {
  return ledgerPaths(ledger.path).some(file => {
    try { return existsSync(file) && readLedger(ledger, file, false).some(entry => entry.mark !== undefined); }
    catch { return false; }
  });
}

// `noted` reads the note of a write in progress (`writeInProgress`). The caller runs `checkDamage` first.
// SC-014 rule 8: ids the ledger or its mirror names that this database still holds as live: a database put
// back from before the withdrawal, or a withdrawal that failed to commit. Reads hide them and nothing is
// erased. What the claim rule already hides is left to that rule.
export function hiddenByLedger(db: DatabaseSync, ledger: Ledger, namespace: string,
    noted: () => number[] | undefined): Set<string> {
  const ids = (files: Entry[][]) => {
    const {withdrawn, replaced} = standing(files, namespace);
    return new Set([...withdrawn, ...replaced.keys()]);
  };
  // The ledgers first, the note after: a line of a write still unfinished is then covered by it. A write
  // that finished in between is seen by asking for the live records again once the note has been read.
  let named = ids(bothLedgers(ledger));
  if (named.size === 0) return named;
  const liveAmong = (wanted: Set<string>) => db.prepare(`SELECT id FROM records WHERE namespace=?
    AND id IN (SELECT value FROM json_each(?)) AND NOT (${claims.WITHDRAWN_ROW})`)
    .all(namespace, JSON.stringify([...wanted])).map(row => String(row.id));
  let live = liveAmong(named);
  if (live.length === 0) return new Set();
  const sizes = noted();
  if (sizes !== undefined) {
    named = ids(ledgersBefore(ledger, sizes));
    live = live.filter(id => named.has(id));
  }
  // Inside a transaction no other write can commit, so this answers as before.
  live = liveAmong(new Set(live));
  if (live.length === 0) return new Set();
  // A note that came back in between is live again, and only the ledger of now says so.
  named = ids(bothLedgers(ledger));
  live = live.filter(id => named.has(id));
  const derived = claims.hasClaims(db) ? claims.derivedFromWithdrawn(db, namespace) : new Set<string>();
  const hidden = new Set(live.filter(id => !derived.has(id)));
  if (hidden.size > 0 && !ledger.warnedByLedger) {
    ledger.warnedByLedger = true;
    ledger.warnings.push({warning: 'WITHDRAWN_BY_LEDGER', record_ids: [...hidden].slice(0, MAX_WARNED_IDS),
      detail: `the withdrawal ledger names ${hidden.size} record(s) that this database still holds, so it is ` +
        'probably an older copy. They are not shown and nothing was erased. To erase each one, revoke it with ' +
        'expected_version 1'});
  }
  return hidden;
}

// What the ledger and its mirror say of the notes: withdrawn, replaced or back in force. The caller runs `checkDamage`
// first; `noted` is that of `hiddenByLedger`.
export function namedNow(ledger: Ledger, namespace: string, noted: () => number[] | undefined): Named {
  const files = bothLedgers(ledger);
  const same = ledger.said?.namespace === namespace && files.every((entries, i) => entries === ledger.said!.files[i]);
  const {named} = same ? ledger.said! : ledger.said = {files, namespace, named: standing(files, namespace)};
  const sizes = named.withdrawn.size === 0 ? undefined : noted();
  return sizes === undefined ? named : standing(ledgersBefore(ledger, sizes), namespace);
}

const NO_ENTRIES: Entry[] = [];
function bothLedgers(ledger: Ledger): Entry[][] {
  return ledgerPaths(ledger.path).map(file => {
    try { return existsSync(file) ? readLedger(ledger, file, false) : NO_ENTRIES; } catch {
      if (!isMirror(ledger, file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
      return NO_ENTRIES;
    }
  });
}

// The same as they were before the write in progress.
function ledgersBefore(ledger: Ledger, sizes: number[]): Entry[][] {
  return ledgerPaths(ledger.path).map((file, index) => {
    try { return parseLedger(readFileSync(file).subarray(0, sizes[index]).toString('utf8')).entries; } catch { return []; }
  });
}

// The notes the ledger or its mirror names only as replaced by a correction. The caller runs `checkDamage` first.
export function correctedIds(ledger: Ledger, namespace: string): Set<string> {
  return new Set(standing(bothLedgers(ledger), namespace).replaced.keys());
}

// The replaced texts this database holds although the ledger names them as withdrawn.
export function warnWithheld(ledger: Ledger, ids: string[]) {
  if (ids.length === 0) return;
  ledger.warnings.push({warning: 'WITHDRAWN_BY_LEDGER', record_ids: ids.slice(0, MAX_WARNED_IDS),
    detail: `the withdrawal ledger names ${ids.length} replaced version(s) whose text this database still holds. They ` +
      'are not shown and nothing was erased. To erase each one, revoke it with expected_version 2'});
}

function marksOf(ledger: Ledger, namespace: string) {
  if (ledger.marks?.namespace === namespace) return ledger.marks;
  checkDamage(ledger, true);
  const found = new Map<string, Mark>();
  for (const file of ledgerPaths(ledger.path)) {
    let entries: Entry[];
    try { entries = existsSync(file) ? readLedger(ledger, file, false) : []; } catch (error) {
      if (!isMirror(ledger, file)) throw gateError('WITHDRAWAL_LEDGER_UNREADABLE');
      continue;
    }
    for (const {namespace: held, id, mark, mark_namespace} of entries) {
      if (held !== namespace || mark === undefined) continue;
      const own = mark_namespace === undefined || found.get(`${mark} ${id}`)?.own === true;
      found.set(`${mark} ${id}`, {id, mark, namespace: mark_namespace ?? held, own});
    }
  }
  return ledger.marks = {namespace, held: [...found.values()]};
}

// Every mark of the namespace in both ledgers.
export const allMarks = (ledger: Ledger, namespace: string): Mark[] => marksOf(ledger, namespace).held;

// The same while what can be recognised as withdrawn in the namespace is the same. The marks are keyed: it tells no text.
export function marksState(ledger: Ledger, namespace: string): string {
  return createHash('sha256').update(JSON.stringify([...new Set(marksOf(ledger, namespace).held.map(mark => mark.mark))].sort())).digest('hex');
}

// The withdrawn records of the namespace that held this text, by their marks. Fails closed when there
// are marks and no key to compare with.
export function matching(ledger: Ledger, namespace: string, text: string): string[] {
  return matcher(ledger, namespace)(text);
}

// The same for many texts: the key is read once.
export function matcher(ledger: Ledger, namespace: string): (text: string) => string[] {
  const find = recognise(marksOf(ledger, namespace).held).find;
  return text => [...new Set(find(text).map(mark => mark.id))];
}

// Which of these marks are of a text, and the keys that made them. Each is compared with its own key and namespace.
export function recognise(marks: Mark[]): {find: (text: string) => Mark[]; keys: Map<string, Buffer>;
    makers: Array<{keyId: string; namespace: string}>; byMark: Map<string, Mark[]>} {
  if (marks.length === 0) return {find: () => [], keys: new Map(), makers: [], byMark: new Map()};
  const ring: Keyring = readKeyring();
  if (ring.status === 'absent') throw keyError('WITHDRAWAL_KEY_MISSING');
  if (ring.status === 'unreadable') throw keyError('WITHDRAWAL_KEY_UNREADABLE');
  const byMark = new Map<string, Mark[]>();
  const makers = new Map<string, {keyId: string; namespace: string}>();
  const keys = new Map<string, Buffer>();
  for (const mark of marks) {
    const keyId = mark.mark.slice(0, mark.mark.indexOf(':'));
    const key = ring.keys.get(keyId);
    if (key === undefined) throw keyError('WITHDRAWAL_KEY_CHANGED');
    keys.set(keyId, key);
    makers.set(`${keyId} ${mark.namespace}`, {keyId, namespace: mark.namespace});
    byMark.set(mark.mark, [...byMark.get(mark.mark) ?? [], mark]);
  }
  return {keys, makers: [...makers.values()], byMark, find: text => [...makers.values()].flatMap(({keyId, namespace}) =>
    byMark.get(markOf(keyId, keys.get(keyId)!, namespace, text)) ?? [])};
}

// Which characters are inside a word. A mark belongs to what it follows, so an accent after a letter is part of its
// word and the variation selector of an emoji is not. A pictograph is not part of one even when Unicode calls it a
// letter (U+2139), and an enclosing mark (the key of a keycap) ends it.
function wordChars(chars: string[]): boolean[] {
  const inWord: boolean[] = [];
  for (const [at, char] of chars.entries()) {
    inWord.push(/[\p{Extended_Pictographic}\p{Me}]/u.test(char) ? false :
      /\p{M}/u.test(char) ? inWord[at - 1] === true : /[\p{L}\p{N}]/u.test(char));
  }
  return inWord;
}

// Whether a phrase holds a withdrawn text whole: between any two places of it that are not inside a word, so also
// glued to another by punctuation or an emoji (`logs/text`, `text.log`). A mark recognises only a whole text, so
// every stretch of the phrase is asked for: only for short phrases. With more than `ceiling` pairs of places to cut
// the phrase is taken to hold one, without comparing.
export function repeatsWithdrawn(ledger: Ledger, namespace: string, phrase: string, ceiling = Infinity): boolean {
  const matches = matcher(ledger, namespace);
  if (marksOf(ledger, namespace).held.length === 0) return false;
  const chars = [...phrase];
  const inWord = wordChars(chars);
  const space = chars.map(char => /\s/u.test(char));
  // A mark that shows nothing (a variation selector) after the last letter does not hide the end of a text.
  const unseen = chars.map(char => /(?=\p{M})\p{Default_Ignorable_Code_Point}/u.test(char));
  const cuts = [...Array(chars.length + 1).keys()].filter(at => !(inWord[at - 1] && inWord[at]) || unseen[at]);
  // A stretch neither starts nor ends in white space: the mark would be that of the stretch without it.
  const starts = cuts.filter(at => at < chars.length && !space[at]);
  const ends = cuts.filter(at => at > 0 && !space[at - 1]);
  if (starts.length * ends.length > ceiling) return true;
  return starts.some(start => ends.some(end => end > start && matches(chars.slice(start, end).join('')).length > 0));
}

// SC-008 annex A6: the withdrawn records whose whole text is inside this one, between any two of its words, whatever
// punctuation touches them there, with other spaces or capitals. A mark recognises only a whole text and does not say how
// long it was, so stretches are asked for one by one. Every stretch, up to MAX_STRETCHES: past it, those of at most as many words
// as fit in that number, and whole lines and sentences together. Longer ones that start or end inside a sentence are not found.
const MAX_STRETCHES = 80_000;
export function within(ledger: Ledger, namespace: string, text: string): string[] {
  const marks = marksOf(ledger, namespace);
  if (marks.held.length === 0) return [];
  // The same text is asked for twice in one write: to replace, and to save.
  if (marks.within?.text !== text) marks.within = {text, found: stretches(ledger, namespace, text)};
  return marks.within.found;
}

function stretches(ledger: Ledger, namespace: string, text: string): string[] {
  const {find, keys, makers, byMark} = recognise(marksOf(ledger, namespace).held);
  const found = new Set(find(text).map(mark => mark.id));
  const lines = normalisedLines(text);
  const words = lines.flat();
  const all = words.length * (words.length + 1) / 2 <= MAX_STRETCHES;
  const longest = all ? words.length : Math.max(1, Math.floor(MAX_STRETCHES / words.length));
  // Where a line or a sentence starts, and the end of the text.
  const starts = new Set([0]);
  let seen = 0;
  for (const line of lines) {
    for (const word of line) { seen++; if (/[.!?…:;]["'»”)\]]*$/u.test(word)) starts.add(seen); }
    starts.add(seen);
  }
  const order = [...starts];
  const runs = Math.max(1, Math.floor(MAX_STRETCHES / 10 / order.length));
  for (const maker of makers) {
    const ask = markStretches(maker.keyId, keys.get(maker.keyId)!, maker.namespace, words, mark => {
      for (const {id} of byMark.get(mark) ?? []) found.add(id);
    });
    for (let i = 0; i < words.length; i++) ask(i, j => j < i + longest);
    if (!all) order.forEach((start, at) => ask(start, j => j < (order[at + runs] ?? words.length), j => j >= start + longest && starts.has(j + 1)));
  }
  return [...found];
}

// SC-014 rule 6: the check was skipped by name. What there is to record about it, and the operator is told.
export function skippedCheck(ledger: Ledger, namespace: string): Array<[string, string]> {
  if (marksOf(ledger, namespace).held.length === 0) return [];
  if (!ledger.warnings.some(warning => warning.warning === 'WITHDRAWAL_CHECK_SKIPPED')) {
    ledger.warnings.push({warning: 'WITHDRAWAL_CHECK_SKIPPED',
      detail: 'this command did not check for withdrawn text, as asked; the database records it'});
  }
  return [['', 'check_skipped']];
}

export function recordAnswer(db: DatabaseSync, namespace: string, id: string, operation: string, answer: Array<[string, string]>) {
  if (answer.length === 0) return;
  const insert = db.prepare('INSERT OR IGNORE INTO withdrawal_overrides VALUES(?,?,?,?,?,?)');
  const at = new Date().toISOString();
  for (const [withdrawn, how] of answer) insert.run(namespace, id, withdrawn, operation, how, at);
}

// SC-014 rule 1: the ledger line of a record that is being withdrawn, with the mark of its text, computed
// while the text is still there. A withdrawal is never held back for want of a key: it applies unmarked
// and the operator is told.
export function entry(db: DatabaseSync, ledger: Ledger, namespace: string, id: string): Entry {
  if (ledgerPaths(ledger.path).length === 0) return {namespace, id};
  const text = db.prepare('SELECT text FROM records WHERE namespace=? AND id=?').get(namespace, id)?.text ??
    history.textOf(db, namespace, id);
  if (typeof text !== 'string') return {namespace, id};
  let ring = readKeyring();
  if (ring.status === 'absent' && !ledgersHoldMarks(ledger)) ring = createKeyring();
  if (ring.status !== 'ok') {
    if (!ledger.warnings.some(warning => warning.warning === 'WITHDRAWAL_NOT_MARKED')) {
      ledger.warnings.push({warning: 'WITHDRAWAL_NOT_MARKED', detail: 'the records are withdrawn, but the withdrawal ' +
        `key is ${ring.status}: no mark was left, so this text will not be recognised if it is saved again. ` +
        'Recover withdrawal.key in the state directory (CORTEX_STATE_DIR, else ~/.local/state/savia-cortex)'});
    }
    return {namespace, id};
  }
  return {namespace, id, mark: markOf(ring.current, ring.keys.get(ring.current)!, namespace, text)};
}

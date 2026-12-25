// The count of what the trial of the full cycle has spent. It fails closed: a ledger that is missing, empty
// or unreadable blocks. Not product code.
//
// First line `CORTEX-ENSAYO 1`, then `S <run> <session> <reserved>` before each session and
// `C <run> <session> <tokens>` after it. A session without its C counts as what it reserved.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The permit of 2026-12-25. The file cannot grant more: these are in the code. */
export const PERMIT = {total: 1_000_000, perRun: 250_000, expires: '2026-12-27T23:00:00+01:00'};
/** What a session is taken to cost before any has been seen. */
export const FIRST_GUESS = 40_000;
const HEADER = 'CORTEX-ENSAYO 1';
const ENTRY = /^([SC]) ([\w.-]+) ([\w.-]+) (\d{1,9})$/;

export class Blocked extends Error {
  constructor(why: string) { super(`BLOCKED: ${why}`); }
}

/** Creates the ledger. Never over an existing file: that would forget what was spent. */
export function create(path: string) {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, `${HEADER}\n`, {flag: 'wx', mode: 0o600});
}

export type Count = {total: number; run: number; worst: number; left: number; leftRun: number};

export function read(path: string, run: string): Count {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    throw new Blocked(`the ledger cannot be read (${(error as NodeJS.ErrnoException).code}): ${path}`);
  }
  if (!text) throw new Blocked(`the ledger is empty: ${path}`);
  const lines = text.split('\n');
  if (lines.pop() !== '' || lines[0] !== HEADER) throw new Blocked(`the ledger is damaged: ${path}`);
  const open = new Map<string, {run: string; tokens: number}>();
  const closed: {run: string; tokens: number}[] = [];
  let worst = 0;
  lines.slice(1).forEach((line, i) => {
    const [, tag, owner, session, number] = ENTRY.exec(line) ?? [];
    const key = `${owner} ${session}`;
    const before = open.get(key);
    if (!tag || (tag === 'S') === Boolean(before)) throw new Blocked(`the ledger is damaged at line ${i + 2}: ${path}`);
    const tokens = Number(number);
    if (tag === 'S') open.set(key, {run: owner, tokens});
    else {
      open.delete(key);
      closed.push({run: owner, tokens});
      worst = Math.max(worst, tokens);
    }
  });
  const all = [...closed, ...open.values()];
  const sum = (entries: typeof all) => entries.reduce((total, one) => total + one.tokens, 0);
  const total = sum(all);
  const own = sum(all.filter(one => one.run === run));
  return {total, run: own, worst: worst || FIRST_GUESS, left: PERMIT.total - total, leftRun: PERMIT.perRun - own};
}

/** Why another session may not start; undefined if it may. `cap` can only lower the cap of a run. */
export function refusal(path: string, run: string, now = Date.now(), cap = PERMIT.perRun): string | undefined {
  const count = read(path, run);
  const leftRun = Math.min(cap, PERMIT.perRun) - count.run;
  if (now >= Date.parse(PERMIT.expires)) return `the permit ended on ${PERMIT.expires}`;
  if (count.worst > count.left) return `the worst session seen (${count.worst}) does not fit in the total left (${count.left})`;
  if (count.worst > leftRun) {
    return `the worst session seen (${count.worst}) does not fit in what this run has left (${leftRun})`;
  }
  return undefined;
}

/** Writes the S line, or throws. Returns the function that writes the C line; unreported is the reservation. */
export function start(path: string, run: string, session: string, now = Date.now()) {
  const why = refusal(path, run, now);
  if (why) throw new Blocked(why);
  const reserved = read(path, run).worst;
  const line = `S ${run} ${session} ${reserved}`;
  if (!ENTRY.test(line)) throw new Blocked(`not a session name the ledger can hold: ${session}`);
  appendFileSync(path, `${line}\n`);
  return (tokens?: number) => {
    const known = Number.isInteger(tokens) && tokens! > 0 && tokens! < 1e9;
    appendFileSync(path, `C ${run} ${session} ${known ? tokens : reserved}\n`);
  };
}

/** One run at a time per ledger. Returns the function that releases it. */
export function lock(path: string): () => void {
  const file = `${path}.lock`;
  try {
    writeFileSync(file, '', {flag: 'wx'});
  } catch (error) {
    throw new Blocked(`cannot lock the ledger (${(error as NodeJS.ErrnoException).code}); another run? ${file}`);
  }
  return () => rmSync(file, {force: true});
}

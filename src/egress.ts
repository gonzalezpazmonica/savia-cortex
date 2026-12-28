// SC-018: the way out. It decides which notes may leave for a language model, what the person is shown before and
// what is written down after. It opens no network and writes nothing in the memory: the sender is given to `deliver`.
// Contract: docs/contracts/egress-v0.md.
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { loadModelConfig, type ModelConfig, type Provider, realConfigPath } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { type Scope, sha } from './schema.ts';
import { Store } from './store.ts';

// What leaves: the texts, each with a number that means something only inside this package.
export type Package = {schema_version: 1; notes: Array<{n: number; text: string}>};
// How to send it. None of it is sent: the key is only named.
export type Route = {provider: Provider; endpoint: string; model: string; key_env?: string; key_file?: string};

export type NoticeNote = {record_id: string; project: string; text: string};
export type Notice = {
  provider: Provider; endpoint: string | null; model: string | null; projects: string[];
  notes: NoticeNote[]; estimated_tokens: number;
  // What a yes is given to: this very notice.
  fingerprint: string;
};

export type Usage = {input_tokens: number; output_tokens: number};
export type Outcome = 'sent' | 'failed' | 'unknown';
// What the sender answers. `reply` is handed back to the caller and is kept nowhere.
export type Delivery = {outcome: Outcome; usage?: Usage; reply?: unknown};
export type Sender = (pack: Package, route: Route) => Promise<Delivery>;

export type Where = {configPath: string | undefined; scopePath: string; database: string;
  // Identifiers of the notes the person took out of the list.
  without: string[]};

const packageOf = (notes: NoticeNote[]): Package =>
  ({schema_version: 1, notes: notes.map(({text}, index) => ({n: index + 1, text}))});

// Not a count: no tokeniser is here. Three bytes to a token errs on the side of the cap.
const estimate = (pack: Package) => pack.notes.length === 0 ? 0 : Math.ceil(Buffer.byteLength(JSON.stringify(pack), 'utf8') / 3);

function allowance(where: Where): {config: ModelConfig; scope: Scope} {
  const identity = loadIdentity(where.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  return {config: loadModelConfig(where.configPath), scope: identity.scope};
}

function fingerprintOf({config, scope}: {config: ModelConfig; scope: Scope}, notes: NoticeNote[]): string {
  const {path: _, ...allowed} = config;
  return sha([allowed, scope.principal, scope.namespace, notes]);
}

type Made = {config: ModelConfig; notice: Notice};

// The notice of what there is now, given to `use` while no write can change the notes it lists (`Store.outgoing`).
function withNotice<T>(where: Where, use: (made: Made) => T): T {
  const allowed = allowance(where);
  const {config, scope} = allowed;
  const made = (all: NoticeNote[]): Made => {
    // A name that is in no list is a mistake, and the note meant would go out.
    if (where.without.some(id => !all.some(note => note.record_id === id))) {
      throw new CortexError('EGRESS_UNKNOWN_NOTE', 'a note to take out is not in the list. Ask for the notice again');
    }
    const out = new Set(where.without);
    const notes = all.filter(note => !out.has(note.record_id));
    return {config, notice: {provider: config.provider, endpoint: config.endpoint, model: config.model,
      projects: config.allowed_projects, notes, estimated_tokens: estimate(packageOf(notes)),
      fingerprint: fingerprintOf(allowed, notes)}};
  };
  if (config.provider === 'none' || config.allowed_projects.length === 0) return use(made([]));
  const store = new Store(where.database, true);
  try {
    return store.outgoing(scope.namespace, config.allowed_projects, all => use(made(all)));
  } finally {
    store.close();
  }
}

export function prepareNotice(where: Where): Notice {
  return withNotice(where, made => made.notice);
}

const changed = () => new CortexError('EGRESS_NOTICE_CHANGED', 'the yes was not given to what there is now. Nothing ' +
  'left. Ask for a new notice');

// ---- Receipts: one line before anything leaves and one when it ends, beside the configuration, for its owner only.
// No line holds a text, a hash of one or a key.

type Going = {event: 'going'; id: string; at: string; provider: string; destination: string; model: string;
  record_ids: string[]; estimated_tokens: number};
type Ended = {event: 'ended'; id: string; at: string; outcome: Outcome; usage: Usage | 'UNKNOWN'};
export type Receipt = Omit<Going, 'event'> & {ended_at: string | null; outcome: Outcome; usage: Usage | 'UNKNOWN'};

const receiptsOf = (configPath: string) => configPath + '.receipts.jsonl';

const unreadable = () => new CortexError('EGRESS_RECEIPTS_UNREADABLE', 'the receipts beside the model configuration cannot ' +
  'be read whole, so what was used is not known and nothing leaves. Repair the file, or put it back from a copy; its ' +
  'owner alone may read it (chmod 600)');

const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
// What was declared, or UNKNOWN. Nothing else of what a sender says is kept.
const usageFrom = (value: unknown): Usage | 'UNKNOWN' => {
  const {input_tokens, output_tokens} = (value ?? {}) as Partial<Usage>;
  return count(input_tokens) && count(output_tokens) ? {input_tokens, output_tokens} : 'UNKNOWN';
};
const OUTCOMES: Outcome[] = ['sent', 'failed', 'unknown'];

function parseReceipts(content: string): Receipt[] {
  if (content === '') return [];
  if (!content.endsWith('\n')) throw unreadable();
  const found = new Map<string, Receipt>();
  for (const line of content.slice(0, -1).split('\n')) {
    let entry: Going | Ended;
    try { entry = JSON.parse(line); } catch { throw unreadable(); }
    if (typeof entry?.id !== 'string' || typeof entry.at !== 'string' || !Number.isFinite(Date.parse(entry.at))) throw unreadable();
    if (entry.event === 'going' && !found.has(entry.id) && count(entry.estimated_tokens) && Array.isArray(entry.record_ids)) {
      const {event: _, ...going} = entry;
      found.set(entry.id, {...going, ended_at: null, outcome: 'unknown', usage: 'UNKNOWN'});
      continue;
    }
    const open = found.get(entry.id);
    if (entry.event !== 'ended' || !open || open.ended_at !== null || !OUTCOMES.includes(entry.outcome)) throw unreadable();
    Object.assign(open, {ended_at: entry.at, outcome: entry.outcome, usage: usageFrom(entry.usage)});
  }
  return [...found.values()];
}

export function readReceipts(configPath: string | undefined): Receipt[] {
  if (configPath === undefined) return [];
  configPath = realConfigPath(configPath) ?? configPath;
  let fd;
  try {
    fd = openSync(receiptsOf(configPath), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw unreadable();
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || (file.mode & 0o077) !== 0) throw unreadable();
    return parseReceipts(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}

// On disk before this returns: a delivery that cannot be written down does not happen.
function append(configPath: string, entry: Going | Ended) {
  const fd = openSync(receiptsOf(configPath), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, JSON.stringify(entry) + '\n');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// One delivery at a time adds up the month and writes its line, so that two of them do not both fit under a cap.
function locked<T>(configPath: string, apply: () => T): T {
  const lock = receiptsOf(configPath) + '.lock';
  let fd;
  try { fd = openSync(lock, 'wx', 0o600); } catch {
    throw new CortexError('EGRESS_BUSY', 'another delivery is writing its receipt, or one was cut while it did. Nothing ' +
      'left. If no other command is running, delete the .lock file beside the receipts');
  }
  try {
    return apply();
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

const usedBy = (receipt: Receipt) => receipt.usage === 'UNKNOWN' ? receipt.estimated_tokens :
  receipt.usage.input_tokens + receipt.usage.output_tokens;

function checkCaps(config: ModelConfig, path: string, estimated: number, now: Date) {
  if (estimated > config.max_tokens_per_pass) {
    throw new CortexError('EGRESS_CAP_EXCEEDED', 'max_tokens_per_pass: this delivery is over it. Take notes out of the list');
  }
  const month = now.toISOString().slice(0, 7);
  const used = readReceipts(path).filter(receipt => new Date(receipt.at).toISOString().slice(0, 7) === month)
    .reduce((total, receipt) => total + usedBy(receipt), 0);
  if (used + estimated > config.max_tokens_per_month) {
    throw new CortexError('EGRESS_CAP_EXCEEDED', 'max_tokens_per_month: what was used this month and this delivery are over it');
  }
}

// One delivery. `yes` is the fingerprint of the notice the person saw: the notice is made again from what there is
// now, and if anything of it changed nothing leaves.
export async function deliver(request: Where & {yes: string; now?: () => Date}, send: Sender):
    Promise<{receipt_id: string; outcome: Outcome; usage: Usage | 'UNKNOWN'; reply?: unknown; receipt_incomplete?: true}> {
  const now = request.now ?? (() => new Date());
  const config = loadModelConfig(request.configPath);
  if (config.provider === 'none' || config.path === undefined) {
    throw new CortexError('EGRESS_NOT_CONFIGURED', 'there is no model configured: nothing leaves');
  }
  const path = config.path;
  const id = randomUUID();
  // Set by the handover. From then on nothing may hide what became of the delivery.
  let handed: Promise<Delivery> | undefined;
  try {
    // The last look. `send` is called before the notes are let go, so no write can commit between the two.
    locked(path, () => withNotice(request, ({config: allowed, notice}) => {
      if (notice.fingerprint !== request.yes) throw changed();
      if (notice.notes.length === 0) throw new CortexError('EGRESS_NOTHING_TO_SEND', 'no note is left to send');
      const at = now();
      checkCaps(allowed, path, notice.estimated_tokens, at);
      // The walk takes a while, and no transaction holds these two files: they are read again after it.
      const again = allowance(request);
      if (again.config.path !== path || fingerprintOf(again, notice.notes) !== request.yes) throw changed();
      append(path, {event: 'going', id, at: at.toISOString(), provider: notice.provider, destination: notice.endpoint!,
        model: notice.model!, record_ids: notice.notes.map(note => note.record_id), estimated_tokens: notice.estimated_tokens});
      const {key_env, key_file} = allowed;
      const pack = packageOf(notice.notes);
      const route = {provider: notice.provider, endpoint: notice.endpoint!, model: notice.model!,
        ...(key_env !== undefined && {key_env}), ...(key_file !== undefined && {key_file})};
      handed = (async () => send(pack, route))();
    }));
  } catch (error) {
    // After the handover what failed is only letting go of the lock or of the database.
    if (handed === undefined) {
      throw error instanceof CortexError && error.code === 'EGRESS_UNKNOWN_NOTE' ? changed() : error;
    }
  }
  // Without the lock, so that the ending is never lost to another delivery. It only adds what this one used. When it
  // cannot be written the receipt stays as `unknown`, which counts the estimate.
  const end = (outcome: Outcome, usage: Usage | 'UNKNOWN') => {
    try {
      append(path, {event: 'ended', id, at: now().toISOString(), outcome, usage});
      return true;
    } catch {
      return false;
    }
  };
  let answer: Delivery;
  try {
    answer = await handed!;
  } catch (error) {
    end('unknown', 'UNKNOWN');
    // The error of a sender may repeat what was sent: it is carried as the cause, which is not printed.
    throw new CortexError('EGRESS_OUTCOME_UNKNOWN', 'the delivery broke off and it is not known whether the notes left', error);
  }
  const outcome = OUTCOMES.includes(answer?.outcome) ? answer.outcome : 'unknown';
  const usage = usageFrom(answer?.usage);
  const written = end(outcome, usage);
  return {receipt_id: id, outcome, usage, ...(answer?.reply !== undefined && {reply: answer.reply}),
    ...(!written && {receipt_incomplete: true as const})};
}

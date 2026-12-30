// SC-018: the way out. It decides which notes may leave for a language model, what the person is shown before and
// what is written down after. It opens no network, starts no program and writes nothing in the memory: the sender is given
// to `deliver` or, for the exam of a model, which carries no note, to `deliverExam`.
// Contract: docs/contracts/egress-v0.md.
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import { destinationOf, loadModelConfig, type ModelConfig, permittedRoute, type Provider, realConfigPath, type Route } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { type Scope, sha } from './schema.ts';
import { Store } from './store.ts';

// What leaves: the texts, each with a number that means something only inside this package.
export type Package = {schema_version: 1; notes: Array<{n: number; text: string}>};
export type { Route };
// How the notes of one yes are asked about: how many calls, each with the whole package, and what the question adds.
export type Plan = {calls: number; overhead_bytes: number};

export type NoticeNote = {record_id: string; project: string; text: string};
export type Notice = {
  provider: Provider; destination: string | null; args: string[]; model: string | null; projects: string[];
  // Of the whole pass: every call of the plan.
  notes: NoticeNote[]; calls: number; estimated_tokens: number;
  // What a yes is given to: this very notice.
  fingerprint: string;
};

export type Usage = {input_tokens: number; output_tokens: number};
export type Outcome = 'sent' | 'failed' | 'unknown';
// What the sender answers. `reply` is handed back to the caller and is kept nowhere.
export type Delivery = {outcome: Outcome; usage?: Usage; calls?: number; reply?: unknown};
export type Sender = (pack: Package, route: Route) => Promise<Delivery>;

export type Where = {configPath: string | undefined; scopePath: string; database: string;
  // Identifiers of the notes the person took out of the list.
  without: string[];
  // One call, and nothing beside the package, unless it is said.
  plan?: Plan;
  // What the caller knows of these notes besides. It is asked in every look, also the last one, before the notes are let go:
  // with a no there is no notice and nothing leaves.
  holds?: (main: Store) => boolean};

const packageOf = (notes: NoticeNote[]): Package =>
  ({schema_version: 1, notes: notes.map(({text}, index) => ({n: index + 1, text}))});

// Not a count: no tokeniser is here. Three bytes to a token errs on the side of the cap.
export const tokensOf = (bytes: number) => Math.ceil(bytes / 3);
const estimate = (pack: Package, {overhead_bytes}: Plan) =>
  pack.notes.length === 0 ? 0 : tokensOf(Buffer.byteLength(JSON.stringify(pack), 'utf8') + overhead_bytes);
const planOf = (where: Where): Plan => where.plan ?? {calls: 1, overhead_bytes: 0};

function allowance(where: Pick<Where, 'configPath' | 'scopePath'>): {config: ModelConfig; scope: Scope} {
  const identity = loadIdentity(where.scopePath);
  if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
  return {config: loadModelConfig(where.configPath), scope: identity.scope};
}

// `before`: how many deliveries had been written when the yes was asked for. It is what makes a yes good once: each
// delivery writes its line, and the next notice is another one.
function fingerprintOf({config, scope}: {config: ModelConfig; scope: Scope}, notes: NoticeNote[], plan: Plan,
    before: number): string {
  const {path: _, ...allowed} = config;
  return sha([allowed, scope.principal, scope.namespace, notes, plan.calls, plan.overhead_bytes, before]);
}

const written = (config: ModelConfig) => config.provider === 'none' ? [] : readReceipts(config.path);

type Made = {config: ModelConfig; notice: Notice};

// The notice of what there is now, given to `use` while no write can change the notes it lists (`Store.outgoing`).
// `done`: the calls of the plan that are already written.
function withNotice<T>(where: Where, use: (made: Made) => T, done = 0): T {
  const allowed = allowance(where);
  const {config, scope} = allowed;
  const plan = planOf(where);
  const before = written(config).length - done;
  const made = (all: NoticeNote[]): Made => {
    // A name that is in no list is a mistake, and the note meant would go out.
    if (where.without.some(id => !all.some(note => note.record_id === id))) {
      throw new CortexError('EGRESS_UNKNOWN_NOTE', 'a note to take out is not in the list. Ask for the notice again');
    }
    const out = new Set(where.without);
    const notes = all.filter(note => !out.has(note.record_id));
    return {config, notice: {provider: config.provider, destination: destinationOf(config), args: config.args,
      model: config.model, projects: config.allowed_projects, notes, calls: notes.length === 0 ? 0 : plan.calls,
      estimated_tokens: plan.calls * estimate(packageOf(notes), plan), fingerprint: fingerprintOf(allowed, notes, plan, before)}};
  };
  if (config.provider === 'none' || config.allowed_projects.length === 0) return use(made([]));
  const store = new Store(where.database, true);
  try {
    return store.outgoing(scope.namespace, config.allowed_projects, all => {
      if (where.holds && !where.holds(store)) throw changed();
      return use(made(all));
    });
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
// No line holds a text, a hash of one or an argument of the program.

type Going = {event: 'going'; id: string; at: string; purpose: 'notes' | 'exam' | 'file'; provider: string; destination: string;
  model: string; record_ids: string[]; calls: number; estimated_tokens: number;
  // Which call of its plan this is, from 0. Only of notes.
  call?: number};
// `calls`: how many were made, when fewer than were to be.
type Ended = {event: 'ended'; id: string; at: string; outcome: Outcome; usage: Usage | 'UNKNOWN'; calls?: number};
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
    if (entry.event === 'going' && !found.has(entry.id) && count(entry.estimated_tokens) && count(entry.calls) && Array.isArray(entry.record_ids)) {
      const {event: _, ...going} = entry;
      found.set(entry.id, {...going, ended_at: null, outcome: 'unknown', usage: 'UNKNOWN'});
      continue;
    }
    const open = found.get(entry.id);
    if (entry.event !== 'ended' || !open || open.ended_at !== null || !OUTCOMES.includes(entry.outcome)) throw unreadable();
    Object.assign(open, {ended_at: entry.at, outcome: entry.outcome, usage: usageFrom(entry.usage),
      calls: count(entry.calls) ? Math.min(entry.calls, open.calls) : open.calls});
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

type Amount = {calls: number; tokens: number};

// `pass`: all of what the yes was given to. `left`: what of it has not been done, this call included.
function checkCaps(config: ModelConfig, path: string, pass: Amount, left: Amount, now: Date) {
  const over = (name: string, what: string) => { throw new CortexError('EGRESS_CAP_EXCEEDED', `${name}: ${what}`); };
  const alone = 'this pass is over it. Take notes out of the list or raise the cap';
  if (pass.calls > config.max_calls_per_pass) over('max_calls_per_pass', alone);
  if (pass.tokens > config.max_tokens_per_pass) over('max_tokens_per_pass', alone);
  const month = now.toISOString().slice(0, 7);
  const used = readReceipts(path).filter(receipt => new Date(receipt.at).toISOString().slice(0, 7) === month);
  const together = 'what was used this month and this pass are over it';
  if (used.reduce((total, receipt) => total + receipt.calls, 0) + left.calls > config.max_calls_per_month) {
    over('max_calls_per_month', together);
  }
  if (used.reduce((total, receipt) => total + usedBy(receipt), 0) + left.tokens > config.max_tokens_per_month) {
    over('max_tokens_per_month', together);
  }
}

export type Done = {receipt_id: string; outcome: Outcome; usage: Usage | 'UNKNOWN'; reply?: unknown; receipt_incomplete?: true};
type Leaving = Pick<Going, 'purpose' | 'record_ids' | 'calls' | 'estimated_tokens' | 'call'>;

function configured(configPath: string | undefined): ModelConfig & {path: string} {
  const config = loadModelConfig(configPath);
  if (config.provider === 'none' || config.path === undefined) {
    throw new CortexError('EGRESS_NOT_CONFIGURED', 'there is no model configured: nothing leaves');
  }
  return {...config, path: config.path};
}

// The receipts of one handover. `look` makes every check and calls `go` last, once.
async function handOver(path: string, now: () => Date, look: (go: (config: ModelConfig, at: Date, what: Leaving,
    send: (route: Route) => Promise<Delivery>) => void) => void): Promise<Done> {
  const id = randomUUID();
  // Set by the handover. From then on nothing may hide what became of the delivery.
  let handed: Promise<Delivery> | undefined;
  try {
    locked(path, () => look((config, at, what, send) => {
      append(path, {event: 'going', id, at: at.toISOString(), provider: config.provider, destination: destinationOf(config)!,
        model: config.model!, ...what});
      const route = permittedRoute(config, what.calls);
      handed = (async () => send(route))();
    }));
  } catch (error) {
    // After the handover what failed is only letting go of the lock or of the database.
    if (handed === undefined) throw error;
  }
  // Without the lock, so that the ending is never lost to another delivery. It only adds what this one used. When it
  // cannot be written the receipt stays as `unknown`, which counts the estimate.
  const end = (outcome: Outcome, usage: Usage | 'UNKNOWN', calls?: number) => {
    try {
      append(path, {event: 'ended', id, at: now().toISOString(), outcome, usage, ...(count(calls) && {calls})});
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
  const written = end(outcome, usage, answer?.calls);
  return {receipt_id: id, outcome, usage, ...(answer?.reply !== undefined && {reply: answer.reply}),
    ...(!written && {receipt_incomplete: true as const})};
}

// One call. `yes` is the fingerprint of the notice the person saw: the notice is made again from what there is
// now, and if anything of it changed nothing leaves. `done`: how many calls of the plan were made before this one.
// Each of them comes through here, so a note withdrawn in between is not sent again.
export async function deliver(request: Where & {yes: string; done?: number; now?: () => Date}, send: Sender): Promise<Done> {
  const now = request.now ?? (() => new Date());
  const {path} = configured(request.configPath);
  const plan = planOf(request);
  const done = request.done ?? 0;
  if (!count(plan.calls) || !count(plan.overhead_bytes) || !count(done) || done >= plan.calls) throw new CortexError('INVALID_INPUT');
  try {
    // The last look. `send` is called before the notes are let go, so no write can commit between the two.
    return await handOver(path, now, go => withNotice(request, ({config: allowed, notice}) => {
      if (notice.fingerprint !== request.yes) throw changed();
      if (notice.notes.length === 0) throw new CortexError('EGRESS_NOTHING_TO_SEND', 'no note is left to send');
      // The calls said to be done are the last ones written, and one after another from the first: the yes of a pass is
      // not good for a call that other deliveries stand in for.
      const last = done === 0 ? [] : written(allowed).slice(-done);
      if (last.length !== done || last.some((receipt, index) => receipt.call !== index)) throw changed();
      const at = now();
      const pack = packageOf(notice.notes);
      const tokens = estimate(pack, plan);
      checkCaps(allowed, path, {calls: plan.calls, tokens: notice.estimated_tokens},
        {calls: plan.calls - done, tokens: (plan.calls - done) * tokens}, at);
      // The walk takes a while, and no transaction holds these two files: they are read again after it.
      const again = allowance(request);
      const before = written(again.config).length - done;
      if (again.config.path !== path || fingerprintOf(again, notice.notes, plan, before) !== request.yes) throw changed();
      go(allowed, at, {purpose: 'notes', record_ids: notice.notes.map(note => note.record_id), calls: 1, estimated_tokens: tokens,
        call: done}, route => send(pack, route));
    }, done));
  } catch (error) {
    throw error instanceof CortexError && error.code === 'EGRESS_UNKNOWN_NOTE' ? changed() : error;
  }
}

// ---- The exam of a model. It carries invented pairs that come with Cortex: no database is named here, so no note
// can leave by this way.

export type ExamPlan = {calls: number; estimated_tokens: number; version: string};
export type ExamNotice = {provider: Provider; destination: string; args: string[]; model: string; calls: number;
  estimated_tokens: number; fingerprint: string};

const examNoticeOf = (config: ModelConfig, plan: ExamPlan): ExamNotice => {
  const {path: _, ...allowed} = config;
  return {provider: config.provider, destination: destinationOf(config)!, args: config.args, model: config.model!,
    calls: plan.calls, estimated_tokens: plan.estimated_tokens, fingerprint: sha(['exam', allowed, plan, written(config).length])};
};

// The caps are looked at here too, so that nobody says yes to what will not be done.
export function prepareExam(configPath: string | undefined, plan: ExamPlan, now = () => new Date()): ExamNotice {
  const config = configured(configPath);
  const amount = {calls: plan.calls, tokens: plan.estimated_tokens};
  checkCaps(config, config.path, amount, amount, now());
  return examNoticeOf(config, plan);
}

export async function deliverExam(request: {configPath: string | undefined; plan: ExamPlan; yes: string; now?: () => Date},
    send: (route: Route) => Promise<Delivery>): Promise<Done> {
  const now = request.now ?? (() => new Date());
  const {path} = configured(request.configPath);
  const {plan} = request;
  return handOver(path, now, go => {
    const config = configured(request.configPath);
    if (config.path !== path || examNoticeOf(config, plan).fingerprint !== request.yes) throw changed();
    const at = now();
    const amount = {calls: plan.calls, tokens: plan.estimated_tokens};
    checkCaps(config, path, amount, amount, at);
    go(config, at, {purpose: 'exam', record_ids: [], calls: plan.calls, estimated_tokens: plan.estimated_tokens}, send);
  });
}

// ---- The text of a file of the person (SC-030). No note goes: the sentences that the caller cut and kept, in one or more
// packages, under the permission of one project, with a notice, a yes to it and a receipt for each call.

export type FileWhere = {configPath: string | undefined; scopePath: string; database: string; project: string;
  packs: Package[]; overhead_bytes: number};
export type FileNotice = {provider: Provider; destination: string; args: string[]; model: string; project: string;
  calls: number; estimated_tokens: number; fingerprint: string};

const fileTokens = (pack: Package, where: FileWhere) => estimate(pack, {calls: 1, overhead_bytes: where.overhead_bytes});

function fileNoticeOf(where: FileWhere, done: number): {config: ModelConfig & {path: string}; scope: Scope; notice: FileNotice} {
  const config = configured(where.configPath);
  const {scope} = allowance(where);
  if (!config.allowed_projects.includes(where.project)) {
    throw new CortexError('EGRESS_PROJECT_NOT_ALLOWED', 'the project is not allowed to leave. Nothing left');
  }
  const {path: _, ...allowed} = config;
  return {config, scope, notice: {provider: config.provider, destination: destinationOf(config)!, args: config.args,
    model: config.model!, project: where.project, calls: where.packs.length,
    estimated_tokens: where.packs.reduce((total, pack) => total + fileTokens(pack, where), 0),
    fingerprint: sha(['file', allowed, scope.principal, scope.namespace, where.project, where.packs, where.overhead_bytes,
      written(config).length - done])}};
}

export function prepareFile(where: FileWhere, now = () => new Date()): FileNotice {
  const {config, notice} = fileNoticeOf(where, 0);
  const pass = {calls: notice.calls, tokens: notice.estimated_tokens};
  if (notice.calls > 0) checkCaps(config, config.path, pass, pass, now());
  return notice;
}

// One call, with the package number `done`. `holds` is asked with a read of the database open, which is kept until the
// package is handed over: what was taken out as withdrawn is still all that there is to take out.
export async function deliverFile(request: FileWhere & {yes: string; done: number; holds: (main: Store) => boolean;
    now?: () => Date}, send: Sender): Promise<Done> {
  const now = request.now ?? (() => new Date());
  const {path} = configured(request.configPath);
  const {done, packs} = request;
  if (!count(done) || done >= packs.length) throw new CortexError('INVALID_INPUT');
  const store = new Store(request.database, true);
  try {
    return await handOver(path, now, go => {
      const {config, scope, notice} = fileNoticeOf(request, done);
      if (config.path !== path || notice.fingerprint !== request.yes) throw changed();
      const last = done === 0 ? [] : written(config).slice(-done);
      if (last.length !== done || last.some((receipt, index) => receipt.call !== index || receipt.purpose !== 'file')) throw changed();
      const at = now();
      const left = packs.slice(done);
      checkCaps(config, path, {calls: notice.calls, tokens: notice.estimated_tokens},
        {calls: left.length, tokens: left.reduce((total, pack) => total + fileTokens(pack, request), 0)}, at);
      store.outgoing(scope.namespace, [], () => {
        if (!request.holds(store)) throw changed();
        go(config, at, {purpose: 'file', record_ids: [], calls: 1, estimated_tokens: fileTokens(packs[done], request), call: done},
          route => send(packs[done], route));
      });
    });
  } finally {
    store.close();
  }
}

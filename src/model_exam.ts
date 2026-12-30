// SC-022: a model proposes nothing until it passes the exam that comes with Cortex, and only of the kind it passed.
// The exam sends invented pairs and no note. Contract: docs/contracts/cir-v0.md, "Reaching a model".
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { deliver, deliverExam, deliverFile, type Done, type FileNotice, type FileWhere, prepareFile, type ExamPlan, type Notice, type Package, type Plan, prepareExam, prepareNotice, tokensOf,
  type Usage, type Where } from './egress.ts';
import { loadModelConfig, type ModelConfig } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { askModel, askSentences, askUnion, sentencesBytes, type SentencesReply, type Kind, promptBytes, questionBytes, QUESTIONS_TEXT, type Reply, type State, unionBytes, type UnionReply } from './model_client.ts';
import { sha } from './schema.ts';

export type { Kind };
export const KINDS: Kind[] = ['same', 'contradiction'];
type Texts = [string, string];
// `yes`: the answer is yes. `no`: its twin, alike in everything that can be seen without understanding it.
export const PAIRS: Record<Kind, Array<{yes: Texts; no: Texts}>> =
  JSON.parse(readFileSync(new URL('./model_exam_pairs.json', import.meta.url), 'utf8'));

// Both orders, three times each. Only six times yes is a proposal.
const TURNS = [false, true, false, true, false, true];
// At most one bad proposal in ten, and at least half of what there was to find.
const MAX_BAD = 0.1;
const MIN_FOUND = 0.5;

const QUESTIONS = KINDS.flatMap(kind => PAIRS[kind].flatMap(({yes, no}) =>
  [{kind, texts: yes, truth: true}, {kind, texts: no, truth: false}]));
export const CALLS = QUESTIONS.length * TURNS.length;
// Of the pairs, the questions and the rules: a change of any of them is another exam, and nobody has to remember it.
export const EXAM_VERSION = sha([PAIRS, QUESTIONS_TEXT, TURNS, MAX_BAD, MIN_FOUND]).slice(0, 16);

export const EXAM_PLAN: ExamPlan = {calls: CALLS, version: EXAM_VERSION, estimated_tokens: TURNS.length *
  QUESTIONS.reduce((total, {kind, texts}) => total + tokensOf(promptBytes(kind, texts)), 0)};

export type Ask = (kind: Kind, pack: Package, swapped: boolean) => Promise<Reply>;
export type Result = {passed: boolean; to_find: number; found: number; bad: number; unstable: number; unusable: number};
export type Stopped = {state: State; reason: string};
// After one of these the next call would fail too, or was not wanted. Nothing is tried again.
const STOPPING: State[] = ['AUTH_REQUIRED', 'ENTITLEMENT_DENIED', 'QUOTA_EXHAUSTED', 'PROVIDER_UNAVAILABLE', 'CANCELLED', 'BUDGET_EXCEEDED'];

export async function runExam(ask: Ask, progress: (done: number) => void = () => {}):
    Promise<{results: Record<Kind, Result>; stopped?: Stopped}> {
  const results = Object.fromEntries(KINDS.map(kind => [kind,
    {passed: false, to_find: PAIRS[kind].length, found: 0, bad: 0, unstable: 0, unusable: 0}])) as Record<Kind, Result>;
  let done = 0;
  for (const {kind, texts, truth} of QUESTIONS) {
    const pack: Package = {schema_version: 1, notes: texts.map((text, index) => ({n: index + 1, text}))};
    const result = results[kind];
    let yes = 0, no = 0;
    for (const swapped of TURNS) {
      const reply = await ask(kind, pack, swapped);
      progress(++done);
      if (reply.state === 'OK') reply.answer === 'yes' ? yes++ : no++;
      else if (STOPPING.includes(reply.state)) return {results, stopped: {state: reply.state, reason: reply.reason}};
      else result.unusable++;
    }
    if (yes === TURNS.length) truth ? result.found++ : result.bad++;
    else if (yes > 0 && no > 0) result.unstable++;
  }
  for (const result of Object.values(results)) {
    result.passed = result.found >= MIN_FOUND * result.to_find && result.bad <= MAX_BAD * (result.found + result.bad);
  }
  return {results};
}

// ---- What was passed, kept beside the configuration and good only for exactly what was examined

type Kept = {schema_version: 1; examined: string; at: string; results: Record<Kind, Result>};
export type Standing = {status: 'NOT_CONFIGURED' | 'NOT_EXAMINED' | 'OUTDATED' | 'EXAMINED'; at?: string;
  results?: Record<Kind, Result>; may_propose: Record<Kind, boolean>};

const keptPath = (configPath: string) => configPath + '.exam.json';
const examinedOf = (config: ModelConfig) => sha([config.provider, config.model, config.command, config.args, config.endpoint,
  config.context_tokens, EXAM_VERSION]);

// Undefined for whatever is not whole: then there is no exam, and nothing is proposed.
function kept(configPath: string): Kept | undefined {
  let fd;
  try { fd = openSync(keptPath(configPath), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return undefined; }
  try {
    const file = fstatSync(fd);
    if (!file.isFile() || (file.mode & 0o022) !== 0) return undefined;
    const data = JSON.parse(readFileSync(fd, 'utf8')) as Kept;
    return data?.schema_version === 1 && typeof data.at === 'string' &&
      KINDS.every(kind => typeof data.results?.[kind]?.passed === 'boolean') ? data : undefined;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export function standing(configPath: string | undefined): Standing {
  const config = loadModelConfig(configPath);
  const none = {same: false, contradiction: false};
  if (config.provider === 'none' || config.path === undefined) return {status: 'NOT_CONFIGURED', may_propose: none};
  const found = kept(config.path);
  if (!found) return {status: 'NOT_EXAMINED', may_propose: none};
  const {at, results} = found;
  if (found.examined !== examinedOf(config)) return {status: 'OUTDATED', at, results, may_propose: none};
  return {status: 'EXAMINED', at, results, may_propose: {same: results.same.passed, contradiction: results.contradiction.passed}};
}

export const examNotice = (configPath: string | undefined) => prepareExam(configPath, EXAM_PLAN);

// `yes` is the fingerprint of the notice of the exam. An exam that stops halfway decides nothing: what an earlier one
// gave stays as it was.
export async function takeExam(request: {configPath: string | undefined; yes: string; signal?: AbortSignal;
    progress?: (done: number) => void}): Promise<{results: Record<Kind, Result>; stopped?: Stopped; receipt_incomplete?: true}> {
  // Of the configuration that the yes was given to: the handover checks that it is still that one.
  const config = loadModelConfig(request.configPath);
  const done = await deliverExam({configPath: request.configPath, plan: EXAM_PLAN, yes: request.yes}, async route => {
    const usage: Usage = {input_tokens: 0, output_tokens: 0};
    let calls = 0, declared = true, left = false;
    const reply = await runExam(async (kind, pack, swapped) => {
      const asked = await askModel(route, pack, kind, swapped, request.signal);
      calls++;
      if (asked.outcome !== 'failed') left = true;
      if (asked.usage) {
        usage.input_tokens += asked.usage.input_tokens;
        usage.output_tokens += asked.usage.output_tokens;
      } else declared = false;
      return asked.reply;
    }, request.progress);
    return {outcome: left ? 'sent' as const : 'failed' as const, calls, ...(declared && {usage}), reply};
  });
  const outcome = done.reply as Awaited<ReturnType<typeof runExam>>;
  if (!outcome.stopped) {
    const path = keptPath(config.path!);
    const data: Kept = {schema_version: 1, examined: examinedOf(config), at: new Date().toISOString(), results: outcome.results};
    rmSync(path + '.new', {force: true});
    writeFileSync(path + '.new', JSON.stringify(data) + '\n', {mode: 0o600, flag: 'wx'});
    renameSync(path + '.new', path);
  }
  return {...outcome, ...(done.receipt_incomplete && {receipt_incomplete: true as const})};
}

// ---- Two notes of the memory. It says whether the model would propose; it proposes nothing and changes nothing.

export type Judgement = {state: 'OK'; propose: boolean} | {state: State; reason: string};

const planFor = (kind: Kind): Plan => ({calls: TURNS.length, overhead_bytes: questionBytes(kind)});

export const pairNotice = (where: Omit<Where, 'plan'>, kind: Kind): Notice => prepareNotice({...where, plan: planFor(kind)});

// The two notes that `where` leaves in the list, asked about as in the exam. The first no decides, and a reply that
// cannot be used throws all of it away.
export async function judgePair(request: Omit<Where, 'plan'> & {yes: string; signal?: AbortSignal}, kind: Kind): Promise<Judgement> {
  const {signal, ...where} = request;
  if (!standing(where.configPath).may_propose[kind]) {
    throw new CortexError('MODEL_NOT_EXAMINED', 'the model of the configuration has not passed the exam for this. Nothing left');
  }
  if (pairNotice(where, kind).notes.length !== 2) throw new CortexError('INVALID_INPUT', 'a model is asked about two notes');
  for (const [done, swapped] of TURNS.entries()) {
    const answer = await deliver({...where, plan: planFor(kind), done}, (pack, route) => askModel(route, pack, kind, swapped, signal));
    const reply = answer.reply as Reply;
    if (reply.state !== 'OK') return reply;
    if (reply.answer === 'no') return {state: 'OK', propose: false};
  }
  return {state: 'OK', propose: true};
}

// ---- Two notes to join (SC-024)

// `cut` gives the numbered sentences of a note. The question has no exam of its own: it is asked only of a model that passed the
// one of "same idea", it answers with numbers alone, and the person reads all that they come to.
export type Cut = (text: string) => string[];

const unionPlan = (texts: string[], cut: Cut): Plan => ({calls: 1, overhead_bytes: unionBytes(texts.map(cut)) -
  Buffer.byteLength(JSON.stringify({schema_version: 1, notes: texts.map((text, i) => ({n: i + 1, text}))}), 'utf8')});

export const unionNotice = (where: Omit<Where, 'plan'>, texts: string[], cut: Cut): Notice => prepareNotice({...where, plan: unionPlan(texts, cut)});

// The numbers it chose, counted through the two notes as the notice lists them.
export async function judgeUnion(request: Omit<Where, 'plan'> & {yes: string; signal?: AbortSignal}, texts: string[], cut: Cut): Promise<UnionReply> {
  const {signal, ...where} = request;
  if (!standing(where.configPath).may_propose.same) {
    throw new CortexError('MODEL_NOT_EXAMINED', 'the model of the configuration has not passed the exam for this. Nothing left');
  }
  const answer = await deliver({...where, plan: unionPlan(texts, cut)}, (pack, route) => askUnion(route, pack, cut, signal));
  return answer.reply as UnionReply;
}

// ---- The sentences of a file (SC-030). Like joining, it has no exam of its own: it is asked only of a model that passed the
// one of "same idea", and nothing it says is kept unless it is in the file.

type FileRequest = Omit<FileWhere, 'overhead_bytes'>;
export const fileNotice = (where: FileRequest): FileNotice => prepareFile({...where, overhead_bytes: sentencesBytes()});

export async function judgeFile(request: FileRequest & {yes: string; done: number; holds: Parameters<typeof deliverFile>[0]['holds'];
    signal?: AbortSignal}): Promise<SentencesReply & {outcome: Done['outcome']}> {
  const {signal, ...where} = request;
  if (!standing(where.configPath).may_propose.same) {
    throw new CortexError('MODEL_NOT_EXAMINED', 'the model of the configuration has not passed the exam for this. Nothing left');
  }
  const answer = await deliverFile({...where, overhead_bytes: sentencesBytes()}, (pack, route) => askSentences(route, pack, signal));
  return {...answer.reply as SentencesReply, outcome: answer.outcome};
}

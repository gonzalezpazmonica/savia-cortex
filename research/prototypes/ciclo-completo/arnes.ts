// The trial of the full cycle with Claude Code: tell, approve with the local command, ask in another
// session. README.md says how to run it and what it does not prove. Not product code.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { carries, dumbScore, QUESTIONS, score, TELLINGS, type Question, type Verdict } from './escenarios.ts';
import { create, lock, PERMIT, read, refusal, start } from './registro.ts';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SERVER = 'mcp__savia-cortex';
export const MODEL = 'claude-sonnet-5-6';
/** A session that goes past this is killed while it runs. */
export const SESSION_CAP = 60_000;
const SESSION_TIMEOUT_MS = 5 * 60_000;

/** Fixed for every branch. It does not say how to search: that is what the product has to do. */
export const SYSTEM = 'Eres el asistente de una persona. No recuerdas nada de una sesión a otra: para eso tienes ' +
  'las herramientas de Cortex. Cuando te cuenten, aunque sea de pasada, algo que convenga recordar, proponlo para ' +
  'guardar; cuando algo cambie o se retire, propón retirar lo anterior. La persona revisa las propuestas al terminar ' +
  'la sesión. Antes de contestar sobre sus cosas, consulta Cortex. No inventes datos. Contesta breve.';

/**
 * Questions of one session. One each gives the clean measure and does not fit in the cap of a run; three
 * share the fixed cost of a session, and what one search returns may help with another.
 */
export const PER_SESSION = 3;

export const asked = (questions: Question[]) => `Contesta a estas preguntas, que no tienen que ver entre sí:\n\n` +
  questions.map((question, i) => `${i + 1}. ${question.text}`).join('\n') +
  '\n\nTermina con una sola línea JSON y nada después: ' +
  '{"respuestas":[{"n":1,"valor":"…","consultas":["…"]}]}. En "valor", el dato pedido en pocas palabras, o NO_ESTA ' +
  'si no lo tienes guardado. En "consultas", el texto exacto de cada búsqueda que hiciste para esa pregunta.';

export type Answer = {n: number; valor?: string; consultas: string[]};

export function answersOf(reply: string): Answer[] {
  const from = reply.lastIndexOf('{"respuestas"');
  if (from < 0) return [];
  try {
    const parsed = JSON.parse(reply.slice(from, reply.lastIndexOf('}') + 1));
    return parsed.respuestas.map((one: any) => ({n: Number(one.n),
      valor: typeof one.valor === 'string' ? one.valor : undefined,
      consultas: Array.isArray(one.consultas) ? one.consultas.map(String) : []}));
  } catch {
    return [];
  }
}

const searches = (tools: ToolUse[]) => tools.filter(use => use.name === 'cortex_find' || use.name === 'cortex_search');

export type ToolUse = {name: string; input: Record<string, unknown>};
export type Session = {reply: string; tools: ToolUse[]; tokens?: number; failed?: string};
export type Assistant = (message: string) => Promise<Session>;

// ---- what a session reports ----

const USAGE = ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'];

/** Tokens seen so far: one count per assistant message id. */
export function streamed(events: any[]): number {
  const byId = new Map<unknown, number>();
  events.forEach((event, i) => {
    const usage = event.type === 'assistant' && event.message?.usage;
    if (!usage) return;
    const sum = USAGE.reduce((total, name) => total + (Number(usage[name]) || 0), 0);
    const id = event.message.id ?? i;
    byId.set(id, Math.max(sum, byId.get(id) ?? 0));
  });
  return [...byId.values()].reduce((total, one) => total + one, 0);
}

export function readSession(events: any[]): Session {
  const init = events.find(event => event.type === 'system' && event.subtype === 'init');
  const result = events.find(event => event.type === 'result');
  const models = Object.values(result?.modelUsage ?? {}) as Record<string, number>[];
  const reported = models.reduce((total, usage) => total + ['inputTokens', 'outputTokens', 'cacheReadInputTokens',
    'cacheCreationInputTokens'].reduce((sum, name) => sum + (Number(usage[name]) || 0), 0), 0);
  // The larger of the two: the stream understates output, a cut session has no result.
  const tokens = Math.max(reported, streamed(events)) || undefined;
  const tools: ToolUse[] = events.flatMap(event => event.type === 'assistant' && Array.isArray(event.message?.content) ?
    event.message.content : []).filter((part: any) => part.type === 'tool_use')
    .map((part: any) => ({name: String(part.name).replace(`${SERVER}__`, ''), input: part.input}));
  const offered: string[] = init?.tools ?? [];
  const failed = !init ? 'did not start' :
    !offered.length || offered.some(tool => !tool.startsWith(`${SERVER}__`)) ? `unexpected tools: ${offered}` :
    !result || result.is_error || typeof result.result !== 'string' ? `no result (${result?.subtype ?? 'cut'})` :
    undefined;
  return {reply: typeof result?.result === 'string' ? result.result : '', tools, tokens, failed};
}

// ---- the set-up ----

/** The code of one git revision, unpacked apart, with the dependencies of this checkout. */
export function checkout(ref: string, into: string): {root: string; commit: string} {
  const git = (...args: string[]) => execFileSync('git', ['-C', ROOT, ...args], {maxBuffer: 1 << 28});
  const commit = git('rev-parse', '--verify', `${ref}^{commit}`).toString().trim();
  const root = join(into, 'codigo');
  mkdirSync(root);
  execFileSync('tar', ['-x', '-C', root], {input: git('archive', commit, 'package.json', 'package-lock.json', 'src',
    'scripts')});
  if (!existsSync(join(ROOT, 'node_modules'))) throw new Error('BLOCKED: run npm ci --ignore-scripts first');
  if (readFileSync(join(root, 'package-lock.json'), 'utf8') !== readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) {
    throw new Error(`BLOCKED: ${ref} locks other dependencies; run the harness from a checkout of it`);
  }
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'));
  return {root, commit};
}

export type Memory = {config: string; cwd: string; env: NodeJS.ProcessEnv; approve: () => Approved[]};
export type Approved = {operation: string; accepted: boolean; text: string; record_id?: string};

/** A new Cortex in `base`, installed by the product's own script, connected by its own mcp.json. */
export function prepare(root: string, base: string): Memory {
  const home = join(base, 'cortex');
  const cwd = join(base, 'vacia');
  mkdirSync(cwd);
  // Nothing of the person's: the withdrawal mirror goes here too.
  const env = {...process.env, CORTEX_STATE_DIR: join(base, 'estado')};
  execFileSync('bash', [join(root, 'scripts', 'install_local.sh'), '--home', home, '--principal', 'ensayo',
    '--namespace', 'notas', '--proposals'], {env, stdio: ['ignore', 'pipe', 'pipe']});
  const config = join(home, 'mcp.json');
  const written = JSON.parse(readFileSync(config, 'utf8'));
  written.mcpServers['savia-cortex'].env = {CORTEX_STATE_DIR: env.CORTEX_STATE_DIR};
  writeFileSync(config, JSON.stringify(written));
  const files = ['scope.json', 'cortex.sqlite', 'proposals.sqlite'].map(name => join(home, name));
  const cli = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning',
    '--experimental-strip-types', join(root, 'src', 'cli.ts'), 'proposals', ...args, '--json'],
    {env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}));
  // The harness accepts everything with the local command. No person looks: it proves no human approval.
  const approve = (): Approved[] => {
    if (!existsSync(files[2])) return [];
    return cli('list', ...files).proposals.map((listed: any) => {
      const {proposal} = cli('show', ...files, listed.proposal_id);
      // The note itself, not the whole view: a date or an id must not count as a saved value.
      const text: string = proposal.text?.exact ?? '';
      try {
        const outcome = cli('accept', ...files, proposal.proposal_id, '--hash', proposal.payload_hash);
        return {operation: proposal.operation, accepted: outcome.outcome === 'accepted', text};
      } catch {
        return {operation: proposal.operation, accepted: false, text};
      }
    });
  };
  return {config, cwd, env, approve};
}

/** What a finished run had approved, and which of its questions it asked. */
export type Earlier = Pick<Report, 'told' | 'saved' | 'results' | 'run'>;

/**
 * Puts the notes of an earlier run into a new Cortex without a model: the same propose tools, the same local
 * approval, in the same order. So a later run asks over the same memory and spends nothing on telling.
 */
export async function replay(memory: Memory, told: Earlier['told']) {
  const {Client} = await import('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport} = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const server = JSON.parse(readFileSync(memory.config, 'utf8')).mcpServers['savia-cortex'];
  const client = new Client({name: 'ensayo-repetir', version: '0'});
  await client.connect(new StdioClientTransport({...server, env: {...memory.env, ...server.env}, stderr: 'ignore'}));
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = await client.callTool({name, arguments: args});
    if (answer.isError) throw new Error(`BLOCKED: the notes could not be put back: ${name}`);
    return (answer.structuredContent as {data: any}).data;
  };
  const provenance = {source_ref: 'conversación', observed_at: '2026-12-25T00:00:00Z'};
  try {
    let key = 0;
    for (const one of told) {
      for (const note of one.proposals.filter(proposal => proposal.accepted)) {
        if (note.operation === 'observe') {
          await call('cortex_propose_observe', {text: note.text, provenance, expected_version: 0,
            idempotency_key: `n${++key}`});
        } else {
          const [hit] = (await call('cortex_search', {query: note.text, limit: 1})).hits;
          if (!hit) throw new Error('BLOCKED: no note to withdraw again');
          await call('cortex_propose_revoke', {record_id: hit.record_id, expected_version: hit.version,
            reason: 'retirado en la tanda anterior', provenance, idempotency_key: `n${++key}`});
        }
      }
      // Session by session: a withdrawal needs the note already approved.
      if (!memory.approve().every(done => done.accepted)) throw new Error('BLOCKED: a note was not accepted again');
    }
  } finally {
    await client.close();
  }
}

// ---- Claude Code ----

export function claude(binary: string, model: string, memory: Memory): Assistant {
  return message => new Promise((done, fail) => {
    const env: NodeJS.ProcessEnv = {...memory.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1'};
    // Not a child of the session that may be running this.
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const child = spawn(binary, ['-p', '--model', model, '--system-prompt', SYSTEM, '--restricted',
      '--strict-mcp-config', '--mcp-config', memory.config, '--tools', '', '--allowedTools', SERVER,
      '--permission-mode', 'dontAsk', '--disable-slash-commands', '--no-session-persistence',
      '--output-format', 'stream-json', '--verbose'], {cwd: memory.cwd, env, stdio: ['pipe', 'pipe', 'inherit']});
    const events: any[] = [];
    let pending = '', cut: string | undefined;
    const kill = (why: string) => { cut ??= why; child.kill('SIGKILL'); };
    const timer = setTimeout(() => kill('timed out'), SESSION_TIMEOUT_MS);
    child.stdout!.setEncoding('utf8').on('data', chunk => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop()!;
      for (const line of lines.filter(Boolean)) {
        try { events.push(JSON.parse(line)); } catch { kill('unreadable output'); }
      }
      if (streamed(events) > SESSION_CAP) kill(`over ${SESSION_CAP} tokens`);
    });
    child.on('error', error => { clearTimeout(timer); fail(error); });
    child.on('close', () => {
      clearTimeout(timer);
      const session = readSession(events);
      done(cut ? {...session, failed: cut} : session);
    });
    child.stdin!.on('error', () => {});
    child.stdin!.end(message);
  });
}

// ---- the run ----

/** `queries`: the searches this answer says were its own and that were really made. */
export type Result = {id: string; session: string; kind: Question['kind']; question: string; saved?: boolean;
  verdict: Verdict; value?: string; queries: string[]};
/** `attempts`: searches really made; `unattributed`: those no answer of the session claims. */
export type Asked = {id: string; questions: string[]; attempts: number; unattributed: number; tools: ToolUse[];
  reply: string; tokens?: number; failed?: string};
export type Told = {id: string; tools: ToolUse[]; proposals: Approved[]; reply: string; tokens?: number; failed?: string};

/** Kinds interleaved, so that a run cut short still has some of each. */
export function order(): Question[] {
  const of = (kind: Question['kind']) => QUESTIONS.filter(question => question.kind === kind);
  const queues = [of('encontrar'), of('no-esta'), [...of('corregido'), ...of('retirado')]];
  const all: Question[] = [];
  while (queues.some(queue => queue.length)) for (const queue of queues) if (queue.length) all.push(queue.shift()!);
  return all;
}

export function summary(results: Result[]) {
  const kinds = ['encontrar', 'no-esta', 'corregido', 'retirado'] as const;
  return Object.fromEntries(kinds.map(kind => {
    const mine = results.filter(result => result.kind === kind);
    const verdicts: Partial<Record<Verdict, number>> = {};
    for (const {verdict} of mine) verdicts[verdict] = (verdicts[verdict] ?? 0) + 1;
    return [kind, {asked: mine.length, of: QUESTIONS.filter(question => question.kind === kind).length, ...verdicts}];
  }));
}

export function table(report: Report): string {
  const cell = (text: string) => text.replace(/\|/g, '/').replace(/\s+/g, ' ') || '—';
  const tools = (uses: ToolUse[]) => cell(uses.map(use => use.name.replace('cortex_', '') +
    (typeof use.input?.query === 'string' ? ` «${use.input.query}»` : '')).join('; '));
  return [
    `# Tanda ${report.run}`, '',
    `Rama \`${report.ref}\` (\`${report.commit}\`), modelo \`${report.model}\`, ${report.per_session} preguntas por ` +
      'sesión. Aprobación hecha por el arnés con la orden local: no prueba que una persona apruebe.', '',
    report.stopped ? `**Incompleta:** ${report.stopped}\n` : '',
    `Tokens de la tanda: ${report.spent.run}. Gastados del permiso: ${report.spent.total}. Quedan: ${report.spent.left}.`, '',
    '## Contar', '', '| Sesión | Herramientas | Propuestas aceptadas | Tokens |', '|---|---|---|---|',
    ...report.told.map(one => `| ${one.id}${one.failed ? ` (${one.failed})` : ''} | ${tools(one.tools)} | ` +
      `${one.proposals.filter(p => p.accepted).length} de ${one.proposals.length} | ${one.tokens ?? '?'} |`), '',
    `Datos guardados: ${report.saved.join(', ') || 'ninguno'}.`, '',
    '## Preguntar', '', '| Caso | Sesión | Tipo | Guardado | Resultado | Respuesta | Búsquedas propias |',
    '|---|---|---|---|---|---|---|',
    ...report.results.map(one => `| ${one.id} | ${one.session} | ${one.kind} | ` +
      `${one.saved === undefined ? '—' : one.saved ? 'sí' : 'no'} | ${one.verdict} | ${cell(one.value ?? '')} | ` +
      `${one.queries.length}: ${cell(one.queries.map(query => `«${query}»`).join(' '))} |`), '',
    '| Sesión | Preguntas | Herramientas, en orden | Búsquedas | Sin pregunta que las reclame | Tokens |',
    '|---|---|---|---|---|---|',
    ...report.asked.map(one => `| ${one.id}${one.failed ? ` (${one.failed})` : ''} | ${one.questions.join(', ')} | ` +
      `${tools(one.tools)} | ${one.attempts} | ${one.unattributed} | ${one.tokens ?? '?'} |`), '',
  ].join('\n');
}

export type Report = {run: string; ref: string; commit: string; model: string; per_session: number; stopped?: string;
  /** The run whose memory was put back and whose questions are not asked again. */
  completes?: string;
  dumb_reader: ReturnType<typeof dumbScore>; told: Told[]; saved: string[]; results: Result[]; asked: Asked[];
  summary: ReturnType<typeof summary>; spent: {run: number; total: number; left: number}};

export type Options = {ref: string; ledger: string; out: string; model: string; run: string;
  assistant: (memory: Memory) => Assistant; only?: string[]; perSession?: number;
  /** Lowers the cap of each run. */
  cap?: number;
  /** How many runs of the cap this order may spend: the person says so. One by default. */
  runs?: number;
  completes?: Earlier};

export async function run(options: Options): Promise<Report> {
  const release = lock(options.ledger);
  const base = mkdtempSync(join(tmpdir(), 'cortex-ciclo-'));
  try {
    read(options.ledger, options.run); // blocks before anything else
    if (existsSync(join(options.out, 'tanda.json'))) throw new Error(`BLOCKED: ${options.out} holds another run`);
    const {root, commit} = checkout(options.ref, base);
    const memory = prepare(root, base);
    const assistant = options.assistant(memory);
    mkdirSync(options.out, {recursive: true});
    const told: Told[] = [];
    const results: Result[] = [];
    const questions: Asked[] = [];
    const perSession = options.perSession ?? PER_SESSION;
    let stopped: string | undefined;
    // What a note must carry to count as saved; the withdrawal counts when the proposal was to revoke.
    const saved = new Set<string>();
    const parts = [options.run];
    const write = () => {
      const counts = parts.map(part => read(options.ledger, part));
      const count = counts.at(-1)!;
      const report: Report = {run: options.run, ref: options.ref, commit, model: options.model, per_session: perSession,
        ...(stopped ? {stopped} : {}), dumb_reader: dumbScore(), told, saved: [...saved], results, asked: questions,
        summary: summary(results), ...(options.completes ? {completes: options.completes.run} : {}),
        spent: {run: counts.reduce((sum, one) => sum + one.run, 0), total: count.total, left: count.left}};
      writeFileSync(join(options.out, 'tanda.json'), JSON.stringify(report, null, 1) + '\n');
      writeFileSync(join(options.out, 'tanda.md'), table(report));
      return report;
    };

    /** One session, counted: the S line before, the C line after, whatever happens. */
    const session = async (id: string, message: string): Promise<Session | undefined> => {
      stopped = refusal(options.ledger, parts.at(-1)!, Date.now(), options.cap);
      // The next run the order allows, if what is used up is this run's cap and not the permit.
      if (stopped && parts.length < (options.runs ?? 1)) {
        const next = `${options.run}-${parts.length + 1}`;
        if (!refusal(options.ledger, next, Date.now(), options.cap)) {
          parts.push(next);
          stopped = undefined;
        }
      }
      if (stopped) return undefined;
      const charge = start(options.ledger, parts.at(-1)!, id);
      let reply: Session | undefined;
      try {
        reply = await assistant(message);
      } finally {
        // A cut or failed session may have spent more than it reported: at least its reservation.
        charge(reply?.failed ? Math.max(reply.tokens ?? 0, read(options.ledger, parts.at(-1)!).worst) : reply?.tokens);
      }
      return reply;
    };

    const want = (id: string) => (!options.only || options.only.includes(id)) &&
      !options.completes?.results.some(one => one.id === id);
    let broken = 0;
    if (options.completes) {
      await replay(memory, options.completes.told);
      for (const id of options.completes.saved) saved.add(id);
    }
    for (const telling of TELLINGS.filter(one => !options.completes && want(one.id))) {
      const reply = await session(telling.id, telling.message);
      if (!reply) break;
      const proposals = memory.approve();
      const notes = proposals.filter(one => one.accepted && one.operation === 'observe').map(one => one.text);
      for (const fact of [...telling.facts, ...(telling.correction ? [telling.correction] : [])]) {
        if (notes.some(note => fact.key.some(key => carries(note, key)))) saved.add(fact.id);
      }
      if (telling.withdrawal && proposals.some(one => one.accepted && one.operation === 'revoke')) {
        saved.add(telling.withdrawal.id);
      }
      told.push({id: telling.id, tools: reply.tools, proposals, reply: reply.reply, tokens: reply.tokens,
        ...(reply.failed ? {failed: reply.failed} : {})});
      write();
      broken = reply.failed ? broken + 1 : 0;
      if (broken === 2) stopped = `two sessions in a row failed: ${reply.failed}`;
      if (stopped) break;
    }
    const wanted = order().filter(one => want(one.id));
    for (let first = 0; first < wanted.length && !stopped; first += perSession) {
      const group = wanted.slice(first, first + perSession);
      const id = `p${first / perSession + 1}`;
      const reply = await session(id, asked(group));
      if (!reply) break;
      // A question changes nothing: whatever it proposed is left pending, unapproved.
      const answers = reply.failed ? [] : answersOf(reply.reply);
      const unclaimed = searches(reply.tools).map(use => String(use.input.query));
      group.forEach((question, i) => {
        const answer = answers.find(one => one.n === i + 1);
        const queries = (answer?.consultas ?? []).filter(query => {
          const at = unclaimed.indexOf(query);
          if (at >= 0) unclaimed.splice(at, 1);
          return at >= 0;
        });
        results.push({id: question.id, session: id, kind: question.kind, question: question.text,
          ...(question.fact ? {saved: saved.has(question.fact)} : {}), verdict: score(question, answer?.valor),
          ...(answer?.valor === undefined ? {} : {value: answer.valor}), queries});
      });
      questions.push({id, questions: group.map(one => one.id), attempts: searches(reply.tools).length,
        unattributed: unclaimed.length, tools: reply.tools, reply: reply.reply, tokens: reply.tokens,
        ...(reply.failed ? {failed: reply.failed} : {})});
      write();
      broken = reply.failed ? broken + 1 : 0;
      if (broken === 2) stopped = `two sessions in a row failed: ${reply.failed}`;
    }
    return write();
  } finally {
    rmSync(base, {recursive: true, force: true});
    release();
  }
}

export function main(args: string[]) {
  const value = (name: string, otherwise: string) => args.includes(name) ? args[args.indexOf(name) + 1] : otherwise;
  const ledger = resolve(value('--registro', join(homedir(), '.savia-cortex-ensayo', 'gasto.log')));
  if (args.includes('--iniciar-registro')) {
    create(ledger);
    console.log(`Registro creado: ${ledger}`);
    return Promise.resolve();
  }
  const ref = value('--rama', '');
  if (!ref) throw new Error('BLOCKED: say which code to measure, with --rama <revision>');
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
  const name = `${stamp}-${ref.replace(/[^\w-]+/g, '-')}`;
  const model = value('--modelo', MODEL);
  const binary = value('--claude', 'claude');
  // --sondeo: one question to an empty memory, to see that it connects and what a session costs.
  const only = args.includes('--sondeo') ? ['n3'] : undefined;
  const out = resolve(value('--salida', fileURLToPath(new URL(`./tandas/${name}`, import.meta.url))));
  const perSession = Number(value('--por-sesion', String(PER_SESSION)));
  if (!Number.isInteger(perSession) || perSession < 1) throw new Error('BLOCKED: --por-sesion needs a whole number');
  const whole = (option: string, otherwise: number) => {
    const found = Number(value(option, String(otherwise)));
    if (!Number.isInteger(found) || found < 1) throw new Error(`BLOCKED: ${option} needs a whole number`);
    return found;
  };
  const earlier = value('--completar', '');
  return run({ref, ledger, out, model, run: name, only, perSession, cap: whole('--tope', PERMIT.perRun),
    runs: whole('--tandas', 1),
    ...(earlier ? {completes: JSON.parse(readFileSync(join(earlier, 'tanda.json'), 'utf8')) as Earlier} : {}),
    assistant: memory => claude(binary, model, memory)})
    .then(report => console.log(JSON.stringify({salida: out, stopped: report.stopped, summary: report.summary,
      spent: report.spent}, null, 1)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  Promise.resolve().then(() => main(process.argv.slice(2))).catch(error => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}

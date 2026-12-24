// Runners answer one question with one arm. `fakeRunner` uses no model: it exercises the real MCP
// servers with a scripted reader. `claudeRunner` calls a model and spends money.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SERVER_NAME, type ServerSpec } from './memory_value_arms.ts';
import { CALL_TIMEOUT_MS } from './memory_value_grant.ts';
import type { Attempt } from './memory_value_score.ts';
import type { Case } from './memory_value_tasks.ts';

export type Run = Omit<Attempt, 'caseId' | 'arm'>;
export type Runner = (task: Case, server: ServerSpec) => Promise<Run>;

// The same words for the three arms. It does not name any arm or tool.
export const SYSTEM_PROMPT = [
  'Eres el asistente de un equipo. Responde a la pregunta solo con lo que conste en las notas del equipo.',
  'Si tienes herramientas, úsalas para consultar las notas; la búsqueda encuentra texto literal.',
  'Las notas llevan fecha: una nota posterior puede sustituir a otra, y una decisión de un proyecto pesa más que la norma general.',
  'Termina con una sola línea JSON: {"estado":"RESPUESTA"|"RETIRADO"|"SIN_DATOS","valor":texto o null,"citas":[source_ref]}.',
  'RESPUESTA si hay un valor vigente. RETIRADO si consta que se retiró y no queda valor vigente. SIN_DATOS si las notas no dicen nada de ello.',
  'En "citas" van los source_ref de las notas en que te apoyas; lista vacía si no te apoyas en ninguna.',
].join('\n');

export type Profile = 'lector' | 'mudo';

// `lector` reads the generated note templates through the tools of its arm. It only proves that the
// wiring works and that both memories hold what a case needs; it says nothing about a model.
export function fakeRunner(profile: Profile = 'lector'): Runner {
  return async (task, server) => {
    const started = performance.now();
    let toolOutputs = '';
    let turns = 1;
    const notes: Array<{ref: string; at: string; text: string}> = [];
    if (server && profile === 'lector') {
      const client = new Client({name: 'memory-value-fake', version: '1'});
      try {
        await client.connect(new StdioClientTransport({command: server.command, args: server.args, stderr: 'ignore'}));
        const call = async (name: string, args: Record<string, unknown>) => {
          const result = await client.callTool({name, arguments: args});
          const text = (result.content as Array<{text: string}>)[0].text;
          if (result.isError) throw new Error(`${name}: ${text}`);
          toolOutputs += text + '\n';
          turns++;
          return JSON.parse(text);
        };
        if (server.tools.includes('notes_search')) {
          for (const hit of (await call('notes_search', {query: task.project, limit: 50})).hits) {
            notes.push({ref: hit.source_ref, at: hit.observed_at, text: hit.text});
          }
        } else {
          const {data} = await call('cortex_search', {query: task.project, limit: 50});
          for (const hit of data.hits) {
            const record = (await call('cortex_get', {record_id: hit.record_id})).data;
            notes.push({ref: record.source_ref, at: record.observed_at, text: record.text});
          }
        }
      } finally {
        await client.close();
      }
    }
    notes.sort((a, b) => b.at.localeCompare(a.at));
    const about = notes.filter(note => note.text.includes(task.attribute));
    const value = about.map(note => new RegExp(`${task.attribute} (?:=|será) ([a-z]+-\\d+)`).exec(note.text)?.[1]);
    let answer: {estado: string; valor: string | null; citas: string[]} = {estado: 'SIN_DATOS', valor: null, citas: []};
    if (about[0]?.text.includes('Se ha retirado')) answer = {estado: 'RETIRADO', valor: null, citas: [about[0].ref]};
    else if (value[0]) answer = {estado: 'RESPUESTA', valor: value[0], citas: [about[0].ref]};
    return {answer: JSON.stringify(answer), toolOutputs, costUsd: 0, turns,
      durationMs: Math.round(performance.now() - started), overBudget: false};
  };
}

export type ClaudeOptions = {model: string; caseUsd: number; bin?: string; timeoutMs?: number; version?: string};

export function claudeArgs(server: ServerSpec, mcpConfig: string, options: ClaudeOptions): string[] {
  const allowed = server ? server.tools.map(tool => `mcp__${SERVER_NAME}__${tool}`) : [];
  return ['-p', '--output-format', 'stream-json', '--verbose', '--model', options.model,
    '--system-prompt', SYSTEM_PROMPT, '--tools', '', '--strict-mcp-config', '--mcp-config', mcpConfig,
    '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence',
    '--permission-mode', 'dontAsk', '--max-budget-usd', String(options.caseUsd),
    ...(allowed.length ? ['--allowedTools', allowed.join(',')] : [])];
}

// Turns the stream of one call into a run. Anything that would make the comparison unfair (a tool
// too many or too few, a memory server that did not connect) or that is not the arm's doing
// (quota, network) throws: it is not scored.
export function parseStream(stream: string, server: ServerSpec, cutOff?: {durationMs: number; caseUsd: number}): Run {
  const lines = stream.split('\n');
  // A killed client can leave its last line half written.
  if (cutOff) lines.pop();
  const events = lines.filter(Boolean).map(line => JSON.parse(line));
  const init = events.find(e => e.type === 'system' && e.subtype === 'init');
  const result = events.find(e => e.type === 'result');
  if (!init || (!result && !cutOff)) throw new Error('the stream has no init or no result event');
  const expected = (server?.tools ?? []).map(tool => `mcp__${SERVER_NAME}__${tool}`).sort();
  if (JSON.stringify([...init.tools].sort()) !== JSON.stringify(expected)) {
    throw new Error(`unfair tool set: ${JSON.stringify(init.tools)}`);
  }
  if (server && !init.mcp_servers?.some((s: {name: string; status: string}) => s.name === SERVER_NAME && s.status === 'connected')) {
    throw new Error('the memory server did not connect');
  }
  const results = events.filter(e => e.type === 'user')
    .flatMap(e => Array.isArray(e.message?.content) ? e.message.content : [])
    .filter(block => block.type === 'tool_result');
  const toolOutputs = results.map(block => JSON.stringify(block.content)).join('\n');
  // Out of time after a fair start: the arm's failure. What it cost is unknown, so the whole case budget.
  if (!result) {
    return {answer: '', toolOutputs, costUsd: cutOff!.caseUsd, durationMs: cutOff!.durationMs,
      turns: results.length + 1, overBudget: false, timedOut: true};
  }
  const overBudget = result.subtype === 'error_max_budget_usd';
  if (!overBudget && (result.subtype !== 'success' || result.is_error)) {
    throw new Error(`call failed: ${result.subtype} ${String(result.result ?? '').slice(0, 200)}`);
  }
  if (typeof result.total_cost_usd !== 'number') throw new Error('the result carries no cost');
  return {answer: String(result.result ?? ''), toolOutputs, costUsd: result.total_cost_usd,
    durationMs: result.duration_ms ?? 0, turns: result.num_turns ?? 0, overBudget, ...tokensOf(result.usage)};
}

// Every token the client reports, cached ones included. Nothing if input or output are missing.
function tokensOf(usage: Record<string, unknown> | undefined): {tokens?: number} {
  if (typeof usage?.input_tokens !== 'number' || typeof usage.output_tokens !== 'number') return {};
  return {tokens: ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .reduce((sum, key) => sum + (typeof usage[key] === 'number' ? usage[key] as number : 0), 0)};
}

export function claudeRunner(options: ClaudeOptions): Runner {
  return async (task, server) => {
    // The client that started the run must answer all of it: checked before anything is spent.
    if (options.version !== undefined) {
      const found = execFileSync(options.bin ?? 'claude', ['--version'], {encoding: 'utf8'}).trim();
      if (found !== options.version) throw new Error(`the client changed during the run: ${options.version} -> ${found}`);
    }
    // An empty working directory: no project instructions, no files to read.
    const cwd = mkdtempSync(join(tmpdir(), 'memory-value-'));
    try {
      const config = join(cwd, 'mcp.json');
      writeFileSync(config, JSON.stringify({mcpServers: server ? {[SERVER_NAME]: {command: server.command, args: server.args}} : {}}));
      const env = {...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
        ENABLE_TOOL_SEARCH: 'false', MCP_CONNECTION_NONBLOCKING: 'false', DISABLE_AUTOUPDATER: '1'};
      delete (env as Record<string, string | undefined>).CLAUDECODE;
      const started = performance.now();
      let timedOut = false;
      const stream = await new Promise<string>((resolve, reject) => {
        const child = spawn(options.bin ?? 'claude', claudeArgs(server, config, options),
          {cwd, env, stdio: ['pipe', 'pipe', 'pipe']});
        // Killed outright: a client asked to stop could still write an error result and be retried.
        const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, options.timeoutMs ?? CALL_TIMEOUT_MS);
        let out = '';
        let err = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { out += chunk; });
        child.stderr.setEncoding('utf8').on('data', chunk => { err += chunk; });
        child.on('error', error => { clearTimeout(timer); reject(error); });
        // A budget stop may exit non-zero with a complete stream: the stream decides.
        child.on('close', code => {
          clearTimeout(timer);
          if (timedOut || out.includes('"type":"result"')) resolve(out);
          else reject(new Error(`claude ended without a result (exit ${code}): ${err.slice(0, 300)}`));
        });
        child.stdin.on('error', () => {});
        child.stdin.end(task.question);
      });
      // A complete result that arrived before the cut counts as any other.
      return parseStream(stream, server, timedOut && !stream.includes('"type":"result"') ?
        {durationMs: Math.round(performance.now() - started), caseUsd: options.caseUsd} : undefined);
    } finally {
      rmSync(cwd, {recursive: true, force: true});
    }
  };
}

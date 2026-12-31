// In front of the program, for each call of the product under a permit: it keeps what was sent and what came back, lets
// no call leave that the permit has no room for, and lets none leave after one that another model answered. The product
// makes its calls one at a time, the exam among them, so this is where they are cut inside. Not product code.
//
//   node puerta.ts <file of what was sent> <program> [its arguments]
import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Consumption } from '../comun/permiso.ts';

/** `left` and `used`: of this go of the product. `over`: a call spent more than the margin of the permit. */
export type Gate = {model: string; margin_tokens: number; usd_per_million_tokens: number; expires: number;
  left: Consumption; used: Consumption; blocked?: 'cap' | 'model'; over?: boolean; others?: string[]};

export const gatePath = (sent: string) => `${sent}.gate`;
export const readGate = (sent: string): Gate => JSON.parse(readFileSync(gatePath(sent), 'utf8'));
export function writeGate(sent: string, gate: Gate): void {
  writeFileSync(`${gatePath(sent)}.new`, JSON.stringify(gate), {mode: 0o600});
  renameSync(`${gatePath(sent)}.new`, gatePath(sent));
}

/** The models that a program says it used and that are not the permit's. */
export const otherModels = (model: string, said: unknown[]) => said.filter((name): name is string => typeof name === 'string')
  .filter(name => name.replace(/\[1m\]$/, '') !== model);

const count = (usage: any, names: string[]) => names.reduce((sum, name) => sum + (Number(usage?.[name]) || 0), 0);

/** The tokens that a reply declares: those of every model it names, or else those of its own count. */
export function declared(reply: any): number {
  const models = Object.values(reply?.modelUsage ?? {});
  return models.length ?
    models.reduce<number>((sum, usage) => sum + count(usage,
      ['inputTokens', 'outputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens']), 0) :
    count(reply?.usage, ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']);
}

const moved = (from: Consumption, by: Consumption, sign: 1 | -1): Consumption => ({tokens: from.tokens + sign * by.tokens,
  requests: from.requests + sign * by.requests, cost: Math.round((from.cost + sign * by.cost) * 1e9) / 1e9});

const refuse = () => {
  process.stdout.write(JSON.stringify({type: 'result', is_error: true, result: 'usage limit of the permit reached'}));
  process.exitCode = 1;
};

function main(): void {
  const [sent, program, ...args] = process.argv.slice(2);
  const prompt = readFileSync(0, 'utf8');
  const gate = readGate(sent);
  const price = (tokens: number) => tokens * gate.usd_per_million_tokens / 1_000_000;
  // What one call may spend and no one can cut once it has left. It is set aside before the call.
  const aside = {tokens: gate.margin_tokens, requests: 1, cost: price(gate.margin_tokens)};
  const fits = gate.left.requests >= 1 && gate.left.tokens >= aside.tokens && gate.left.cost >= aside.cost - 1e-9 &&
    Date.now() < gate.expires;
  if (gate.blocked || !fits) {
    writeGate(sent, {...gate, blocked: gate.blocked ?? 'cap'});
    return refuse();
  }
  // Charged before it leaves: a call that is killed on its way stays charged.
  writeGate(sent, {...gate, left: moved(gate.left, aside, -1), used: moved(gate.used, aside, 1)});
  appendFileSync(sent, prompt + '\n');
  const run = spawnSync(program, args, {input: prompt, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'],
    env: {...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1'},
    timeout: Math.max(1, gate.expires - Date.now()), maxBuffer: 4 * 1024 * 1024});
  const output = run.stdout ?? '';
  appendFileSync(`${sent}.replies`, output + '\n');
  let reply: any;
  try { reply = JSON.parse(output); } catch { reply = undefined; }
  const tokens = declared(reply);
  // With no count of its own, what was set aside is what it cost.
  const real = tokens ? {tokens, requests: 1, cost: Number(reply.total_cost_usd) || price(tokens)} : aside;
  const after: Gate = {...gate, left: moved(gate.left, real, -1), used: moved(gate.used, real, 1)};
  const names = Object.keys(reply?.modelUsage ?? {});
  const others = otherModels(gate.model, names);
  if (others.length || (reply && reply.is_error !== true && names.length === 0)) {
    after.blocked = 'model';
    after.others = others.length ? [...new Set(others)] : ['none named'];
  } else if (tokens > gate.margin_tokens) {
    after.blocked = 'cap';
    after.over = true;
  }
  writeGate(sent, after);
  process.stdout.write(output);
  process.exitCode = run.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();

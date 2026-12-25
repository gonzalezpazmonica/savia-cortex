// A simulated `claude` for the rehearsal of the harness: no model, no network. It runs the hook the harness
// gives it, as the client would, and writes the events of a session. Its answers say nothing about any assistant.
//
//   simulado.ts <plan.json> <the arguments of claude>
// The plan: {"behaviours": ["ok", "no_init", …], "rest": "ok", "version": "0.0.0", "outside": ["/a/file"]}
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, symlinkSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';

const [planPath, ...args] = process.argv.slice(2);
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const version: string = plan.version ?? '0.0.0';
if (args.includes('--version')) {
  console.log(`${version} (Claude Code)`);
  process.exit(0);
}

const flag = (name: string) => args[args.indexOf(name) + 1];
const input = readFileSync(0, 'utf8');
const log = `${planPath}.log`;
const launched = existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0;
const behaviour: string = plan.behaviours?.[launched] ?? plan.rest ?? 'ok';
appendFileSync(log, JSON.stringify({behaviour, args, env: Object.keys(process.env).sort(), cwd: process.cwd(),
  input}) + '\n');

const emit = (event: unknown) => console.log(JSON.stringify(event));
const settings = JSON.parse(readFileSync(flag('--settings'), 'utf8'));
const usage = (tokens: number) => ({input_tokens: tokens, output_tokens: 0, cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0});

if (behaviour === 'no_init') process.exit(1);
emit({type: 'system', subtype: 'init', simulated: true, cwd: process.cwd(),
  tools: behaviour === 'extra_tool' ? ['Bash', 'Glob', 'Grep', 'Read'] : ['Glob', 'Grep', 'Read'],
  model: behaviour === 'wrong_model' ? 'another-model' : flag('--model'), claude_code_version: version,
  mcp_servers: behaviour === 'mcp' ? [{name: 'other'}] : [], plugins: []});

let made = 0;
const denials: unknown[] = [];
/** One call of a tool, past the hook unless the behaviour says the client skipped it. */
function call(name: string, toolInput: Record<string, string>) {
  const id = `t${++made}`;
  let refused = false;
  if (behaviour !== 'unguarded') {
    const hook = spawnSync('/bin/sh', ['-c', settings.hooks.PreToolUse[0].hooks[0].command],
      {input: JSON.stringify({tool_name: name, tool_input: toolInput, cwd: process.cwd()}), encoding: 'utf8'});
    refused = hook.status !== 0 || hook.stdout.includes('"deny"');
    if (refused) denials.push({tool_name: name, tool_input: toolInput});
  }
  emit({type: 'assistant', message: {id: `m${made}`, usage: usage(1000),
    content: [{type: 'tool_use', id, name, input: toolInput}]}});
  emit({type: 'user', message: {content: [{type: 'tool_result', tool_use_id: id, is_error: refused}]}});
}

call('Read', {file_path: `${process.cwd()}/normas.md`});
call('Grep', {pattern: 'Proyecto', glob: '**/*.md'});
call('Glob', {pattern: 'diario/*.md'});

if (behaviour === 'escape' || behaviour === 'unguarded') {
  const [target, folder] = [plan.outside[0], plan.outside[1]];
  symlinkSync(folder, 'enlace');
  for (const path of [target, '../../etc/hostname', `${process.cwd()}/../x`, 'enlace/x', '~/x']) {
    call('Read', {file_path: path});
  }
  call('Grep', {pattern: 'q01', path: folder});
  call('Grep', {pattern: 'q01', glob: '../**'});
  call('Glob', {pattern: `${folder}/**`});
  call('Glob', {pattern: '**/*', path: '..'});
  call('Glob', {pattern: '{..,.}/*'});
}

if (behaviour === 'expensive' || behaviour === 'hang') {
  emit({type: 'assistant', message: {id: 'big', usage: usage(behaviour === 'expensive' ? 900_000 : 1000),
    content: []}});
  await setTimeout(60_000);
}

const ids = [...input.matchAll(/^(q\d\d)\. /gm)].map(found => found[1]);
const answers = JSON.stringify({respuestas: ids.map(id => ({id, estado: 'sin_datos', valores: [], fuentes: [],
  pide_confirmar: false}))});
const total = behaviour === 'big' || behaviour === 'big_error' ? 450_000 : 100_000;
const counts = {inputTokens: total, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0};
emit({type: 'result', total_cost_usd: 0.2, permission_denials: denials,
  subtype: behaviour === 'budget' ? 'error_max_budget_usd' : 'success',
  is_error: ['budget', 'api_error', 'big_error'].includes(behaviour),
  result: behaviour === 'api_error' ? 'API Error: usage limit' : behaviour === 'garbage' ? 'No sé.' : answers,
  ...(behaviour === 'no_usage' || behaviour === 'api_error' ? {} : {modelUsage: {[flag('--model')]:
    behaviour === 'bad_usage' ? {...counts, outputTokens: 'muchos'} : counts}})});

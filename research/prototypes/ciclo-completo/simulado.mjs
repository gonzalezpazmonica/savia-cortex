#!/usr/bin/env node
// A stand-in for `claude -p`: no model and no spending. It connects to the server of --mcp-config with the
// real MCP client, saves each sentence it is told and searches each question as written. For the tests.
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const option = name => process.argv[process.argv.indexOf(name) + 1];
const message = readFileSync(0, 'utf8');
const server = JSON.parse(readFileSync(option('--mcp-config'), 'utf8')).mcpServers['savia-cortex'];
const client = new Client({name: 'simulado', version: '0'});
await client.connect(new StdioClientTransport({...server, env: {...process.env, ...server.env}}));
const print = event => process.stdout.write(JSON.stringify(event) + '\n');
print({type: 'system', subtype: 'init',
  tools: (await client.listTools()).tools.map(tool => `mcp__savia-cortex__${tool.name}`)});

let turn = 0;
const call = async (name, args) => {
  print({type: 'assistant', message: {id: `m${++turn}`, usage: {input_tokens: 10, output_tokens: 1},
    content: [{type: 'tool_use', name: `mcp__savia-cortex__${name}`, input: args}]}});
  return (await client.callTool({name, arguments: args})).structuredContent?.data;
};
let reply = 'Hecho.';
const questions = [...message.matchAll(/^(\d+)\. (.+)$/gm)];
if (questions.length) {
  const respuestas = [];
  for (const [, n, question] of questions) {
    // A name in the question, if it has one, is all it searches: some notes must be found.
    const query = /(?<!^)(?<![¿])(?<![\p{L}])\p{Lu}\p{Ll}{3,}/u.exec(question)?.[0] ?? question;
    const found = await call('cortex_find', {query, limit: 1});
    const note = found?.hits[0] && await call('cortex_get', {record_id: found.hits[0].record_id});
    respuestas.push({n: Number(n), valor: note?.text ?? 'NO_ESTA', consultas: [query]});
  }
  reply = JSON.stringify({respuestas});
} else {
  for (const [i, text] of message.split(/(?<=\.) /).entries()) {
    await call('cortex_propose_observe', {text, expected_version: 0, idempotency_key: `${process.pid}-${i}`,
      provenance: {source_ref: 'conversacion', observed_at: '2026-12-25T00:00:00Z'}});
  }
}
client.close();
print({type: 'result', subtype: 'success', result: reply,
  modelUsage: {simulado: {inputTokens: 100, outputTokens: 10}}});

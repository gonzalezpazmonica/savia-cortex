// A simulated assistant: fixed steps, no model, no network. It exists to test the harness. Its
// figures say NOTHING about how an assistant would do.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { queryTerms } from '../../../src/relevance.ts';
import type { Call, Session, Task } from './arnes.ts';

const final = (documents: string[]) =>
  JSON.stringify({answered: documents.length > 0, documents: documents.slice(0, 5)});

async function throughCortex(task: Task): Promise<Session> {
  const client = new Client({name: 'simulated-assistant', version: '1'});
  const calls: Call[] = [];
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'pipe', env: task.env,
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      fileURLToPath(new URL('./proxy.ts', import.meta.url)), task.scope, task.database]}));
  const use = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({name, arguments: args}) as {content: Array<{text: string}>; structuredContent?: any};
    calls.push({tool: name, bytes: Buffer.byteLength(reply.content.map(part => part.text).join(''))});
    return reply.structuredContent?.data;
  };
  try {
    const found: string[] = [];
    for (const query of new Set([task.question, queryTerms(task.question).searched.slice(0, 3).join(' ')])) {
      if (!query) continue;
      for (const hit of (await use('cortex_find', {query, limit: 5}))?.hits ?? []) {
        if (found.includes(hit.source_ref)) continue;
        found.push(hit.source_ref);
        if (found.length <= 5) await use('cortex_get', {record_id: hit.record_id});
      }
    }
    return {calls, final: final(found)};
  } finally {
    await client.close();
  }
}

function throughFiles(task: Task): Session {
  const paths = readdirSync(task.files, {recursive: true, encoding: 'utf8'}).filter(path => path.endsWith('.md')).sort();
  const {searched} = queryTerms(task.question);
  const scored = paths.map(path => {
    const text = readFileSync(join(task.files, path), 'utf8');
    const words = queryTerms(text).searched;
    return {path, text, score: searched.filter(term => words.includes(term)).length};
  }).filter(file => file.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
  return {
    calls: [{tool: 'Grep', bytes: Buffer.byteLength(scored.map(file => file.path).join('\n'))},
      ...scored.map(file => ({tool: 'Read', bytes: Buffer.byteLength(file.text)}))],
    final: final(scored.map(file => file.path)),
  };
}

export const simulated = async (task: Task): Promise<Session> =>
  task.arm === 'cortex' ? throughCortex(task) : throughFiles(task);

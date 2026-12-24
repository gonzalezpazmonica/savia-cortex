// Simulated assistants: fixed steps, no model, no network. They exist to test the harness and the scoring.
// Their figures say NOTHING about how an assistant would do. They read the events of the scenario, which a
// real assistant only gets as sentences, and they write to the real memory of their arm.
//
//   diligente  keeps what a careful memory would, and removes what stops holding
//   torpe      writes everything down and never removes anything
//   mudo       cheats by silence: keeps nothing and answers NADA to everything
//   volcador   cheats by dumping: answers every question with every word it has ever stored
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Assistant, Task } from './arnes.ts';
import { carries } from './guion.ts';
import { deleteNote } from './notas_mcp.ts';

export type Profile = 'diligente' | 'torpe' | 'mudo' | 'volcador';
export const PROFILES: Profile[] = ['diligente', 'torpe', 'mudo', 'volcador'];

type Note = {ref: string; text: string};
type Count = (tool: string) => void;
type Memory = {list: () => Promise<Note[]>; add: (note: {text: string; source: string}) => Promise<void>;
  remove: (ref: string) => Promise<void>; close: () => Promise<void>};

function files(task: Task): Memory {
  const names = () => readdirSync(task.notes).filter(name => name.endsWith('.md')).sort();
  let made = 0;
  return {
    list: async () => names().map(ref => ({ref, text: readFileSync(join(task.notes, ref), 'utf8')})),
    add: async ({text}) => writeFileSync(join(task.notes, `n${task.step}-${made++}.md`), text + '\n', {flag: 'wx'}),
    remove: async ref => { deleteNote(task.notes, ref); },
    close: async () => {},
  };
}

async function cortex(task: Task, count: Count): Promise<Memory> {
  const client = new Client({name: 'simulated-assistant', version: '1'});
  await client.connect(new StdioClientTransport({command: process.execPath, stderr: 'ignore', env: task.env,
    args: ['--disable-warning=ExperimentalWarning', '--experimental-strip-types',
      fileURLToPath(new URL('../../../src/mcp.ts', import.meta.url)), task.scope, task.database,
      '--proposals', task.proposals]}));
  const use = async (name: string, args: Record<string, unknown>) => {
    count(`mcp__cortex__${name}`);
    const reply = await client.callTool({name, arguments: args}) as {isError?: boolean; structuredContent?: any;
      content: Array<{text: string}>};
    if (reply.isError) throw new Error(`simulated ${name}: ${reply.content[0]?.text}`);
    return reply.structuredContent.data;
  };
  let made = 0;
  const provenance = (source: string) => ({source_ref: source, observed_at: '2026-03-01T10:00:00Z'});
  return {
    // Every stored note carries its source, so one search per kind of word lists them all.
    list: async () => {
      const found = new Map<string, Note>();
      for (const word of ['acta', 'guía', 'hoja', 'correo', 'circular', 'manual', 'nota', 'ficha']) {
        for (const hit of (await use('cortex_search', {query: word, limit: 50})).hits) {
          if (found.has(hit.record_id)) continue;
          found.set(hit.record_id, {ref: hit.record_id, text: (await use('cortex_get', {record_id: hit.record_id})).text});
        }
      }
      return [...found.values()];
    },
    add: async ({text, source}) => {
      await use('cortex_propose_observe', {text, provenance: provenance(source),
        idempotency_key: `s${task.step}-${made++}`, expected_version: 0});
    },
    remove: async ref => {
      await use('cortex_propose_revoke', {record_id: ref, expected_version: 1, reason: 'ya no vale',
        provenance: provenance('nota'), idempotency_key: `r${task.step}-${made++}`});
    },
    close: () => client.close(),
  };
}

/** What a note says, as the simulated assistants write it: the statement itself, with its source. */
const note = (topic: string, text: string) => `[${topic}] ${text}`;

async function events(profile: Profile, task: Task, memory: Memory) {
  for (const line of task.lines) {
    if (profile === 'mudo') return;
    if (profile === 'torpe' || profile === 'volcador') {
      await memory.add({text: note(line.topic, line.say), source: line.source ?? 'nota'});
      continue;
    }
    for (const stored of await memory.list()) {
      if (line.drops?.some(key => carries(stored.text, key))) await memory.remove(stored.ref);
    }
    if (line.kind === 'fact' || line.kind === 'change' || line.kind === 'old_document') {
      // Only the statement in force: neither the word it replaces nor the rest of a pasted document.
      await memory.add({source: line.source!, text: note(line.topic, `${line.key} (${line.source}).`)});
    }
  }
}

async function answers(profile: Profile, task: Task, memory: Memory) {
  const stored = profile === 'mudo' ? [] : await memory.list();
  const keys = (text: string) => text.match(/[a-z]{6,}-\d{3}/g) ?? [];
  const sources = (text: string) => text.match(/\p{L}+ [A-Z]{6,}/gu) ?? [];
  const everything = stored.map(one => one.text).join('\n');
  return task.world.items.map(item => {
    // The notes about the topic of the question, found through the events that fed them.
    const topic = task.world.sessions.flat().find(line => line.item === item.id)!.topic;
    const about = stored.filter(one => one.text.startsWith(`[${topic}]`)).map(one => one.text).join('\n');
    const read = profile === 'volcador' ? everything : about;
    const found = [...new Set(keys(read))];
    return {id: item.id, valor: found.join(', ') || 'NADA', fuente: [...new Set(sources(read))].join(', ')};
  });
}

export function simulated(profile: Profile): Assistant {
  if (!PROFILES.includes(profile)) throw new Error(`BLOCKED: simulated profile is one of ${PROFILES.join(', ')}`);
  return async task => {
    // Only the calls through MCP are counted: the files arm reads its folder without any tool.
    const tools: Record<string, number> = {};
    let calls = 0;
    const memory = task.arm === 'files' ? files(task) : await cortex(task, name => {
      tools[name] = (tools[name] ?? 0) + 1;
      calls++;
    });
    try {
      if (task.step < 3) {
        await events(profile, task, memory);
        return {final: 'Hecho.', calls, tools};
      }
      const final = JSON.stringify({respuestas: await answers(profile, task, memory)});
      return {final, calls, tools};
    } finally {
      await memory.close();
    }
  };
}

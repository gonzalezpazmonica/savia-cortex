// Runners answer one question with one arm. The only one, `fakeRunner`, is local and deterministic: it
// uses no model and exercises the real MCP servers with a scripted reader.

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ServerSpec } from './memory_value_arms.ts';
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
        await client.connect(new StdioClientTransport({command: server.command, args: server.args, env: server.env, stderr: 'ignore'}));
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

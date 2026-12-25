// Baseline arm: exact search over the same notes. Same matching rule as Cortex (literal substring,
// ASCII case folding) and newest first; hits carry their text, as grep does.
// Usage: node --experimental-strip-types exact_search_mcp.ts <notes.json>

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { Note } from './memory_value_tasks.ts';

const fold = (text: string) => text.replace(/[A-Z]+/g, run => run.toLowerCase());

export function exactSearch(notes: Note[], query: string, limit: number) {
  const wanted = fold(query);
  const found = notes.filter(note => fold(note.text).includes(wanted))
    .sort((a, b) => b.observedAt.localeCompare(a.observedAt));
  return {hits: found.slice(0, limit).map(n => ({source_ref: n.ref, observed_at: n.observedAt, text: n.text})),
    truncated: found.length > limit};
}

async function main() {
  const notes = JSON.parse(readFileSync(process.argv[2], 'utf8')) as Note[];
  const server = new Server({name: 'exact-search', version: '1'}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools: [{
    name: 'notes_search',
    description: 'Search the team notes for a literal substring. Returns matching notes with their text, newest first.',
    inputSchema: {type: 'object', additionalProperties: false, required: ['query', 'limit'],
      properties: {query: {type: 'string', minLength: 1}, limit: {type: 'integer', minimum: 1, maximum: 50}}},
  }]}));
  server.setRequestHandler(CallToolRequestSchema, ({params}) => {
    const {query, limit} = (params.arguments ?? {}) as {query?: unknown; limit?: unknown};
    if (typeof query !== 'string' || !query || typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 50) {
      return {isError: true, content: [{type: 'text', text: 'INVALID_INPUT'}]};
    }
    return {content: [{type: 'text', text: JSON.stringify(exactSearch(notes, query, limit))}]};
  });
  await server.connect(new StdioServerTransport());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

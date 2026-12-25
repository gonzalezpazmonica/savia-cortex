// One tool the file arm lacks: deleting a note. It only deletes Markdown files inside the notes folder.
//
//   node --experimental-strip-types notas_mcp.ts <notes folder>
import { realpathSync, rmSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export function deleteNote(folder: string, path: string): string {
  const root = realpathSync(folder);
  const target = resolve(root, path);
  try {
    if (!target.endsWith('.md') || !(realpathSync(dirname(target)) + sep).startsWith(root + sep)) {
      return 'No se borra: solo notas .md de tu memoria.';
    }
    rmSync(target);
    return 'Borrada.';
  } catch {
    return 'No existe esa nota.';
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const server = new Server({name: 'notas', version: '1'}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools: [{name: 'borrar_nota',
    description: 'Borra una nota Markdown de tu memoria.',
    inputSchema: {type: 'object', properties: {path: {type: 'string'}}, required: ['path'],
      additionalProperties: false}}]}));
  server.setRequestHandler(CallToolRequestSchema, request => ({content: [{type: 'text',
    text: deleteNote(process.argv[2], String(request.params.arguments?.path ?? ''))}]}));
  await server.connect(new StdioServerTransport());
}

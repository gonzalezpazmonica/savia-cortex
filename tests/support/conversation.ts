// A client of the MCP server and a made-up person who answers its forms: for the tests that go through the tidy tray in the
// conversation. Invented data only.
import assert from 'node:assert/strict';
import { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { NODE_FLAGS, root, type Json } from './proposals.ts';

export type Asked = {message: string; requestedSchema: {properties: Record<string, Json>; required?: string[]}};
export type Person = (asked: Asked, turn: number) => Json | Promise<Json>;
type Files = {scopePath: string; database: string; proposals: string};

export async function conversation(t: TestContext, f: Files, options: {person?: Person; flags?: string[]; env?: Record<string, string>} = {}) {
  const asked: Asked[] = [];
  const client = new Client({name: 'cortex-conversation-test', version: '1.0.0'}, {capabilities: options.person ? {elicitation: {}} : {}});
  let person = options.person;
  if (person) {
    client.setRequestHandler(ElicitRequestSchema, async request => {
      const params = request.params as unknown as Asked;
      asked.push(params);
      return await person!(params, asked.length) as never;
    });
  }
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...NODE_FLAGS, 'src/mcp.ts', f.scopePath, f.database, '--proposals', f.proposals, ...(options.flags ?? ['--form', '--tidy', '--criteria'])],
    env: {...process.env as Record<string, string>, ...options.env}});
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += chunk; });
  await client.connect(transport);
  t.after(() => client.close());
  const {tools} = await client.listTools();
  const raw = async (name: string, args: Json = {}, signal?: AbortSignal) => await client.callTool({name, arguments: args}, undefined, {signal}) as Json;
  const call = async (name: string, args: Json = {}): Promise<Json> => {
    const result = await raw(name, args);
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent.data;
  };
  const batch = async (kind?: string): Promise<Json> => (await call('cortex_tidy_batch', kind === undefined ? {} : {kind})).batch;
  // Reads the batch and asks the person about it, as an assistant does.
  const ask = async (kind?: string): Promise<Json> => {
    const {kind: name, skip, batch_hash} = await batch(kind);
    return call('cortex_tidy_ask', {kind: name, skip, batch_hash});
  };
  return {client, tools, raw, call, batch, ask, asked, stderr: () => stderr, become: (next: Person) => { person = next; }};
}

export const CANCEL: Person = () => ({action: 'cancel'});
const isPage = (asked: Asked) => 'page' in asked.requestedSchema.properties;
export const optionsOf = (asked: Asked): string[] => Object.values(asked.requestedSchema.properties)[0]!.enum;

// Who chooses the option that begins so in every field; what has to be read before is read to its end, and then answered.
export function chooses(start: RegExp): Person {
  return asked => {
    if (isPage(asked)) return {action: 'accept', content: {page: asked.requestedSchema.properties.page!.enum[0]}};
    return {action: 'accept', content: Object.fromEntries(Object.entries(asked.requestedSchema.properties).map(([name, field]) => {
      const first: string = field.enum[0];
      const found = /^leer/.test(first) && !/^leer/.test(start.source.slice(1)) ? first : field.enum.find((label: string) => start.test(label));
      assert.ok(found, `${start} in ${field.enum}`);
      return [name, found];
    }))};
  };
}

const ROW = 72;
/** Every form fits: four rows of message, one of title and description, one for each option (docs/specs/SC-021-tidy-in-conversation.md). */
export function fits({message, requestedSchema}: Asked) {
  const lines = message.split('\n');
  if (lines.length > 1) { assert.ok(lines.length <= 4, message); for (const line of lines) assert.ok(line.length <= ROW, line); }
  else assert.ok(message.length <= 4 * ROW, message);
  const fields = Object.values(requestedSchema.properties);
  const room = 68 - Math.max(...fields.map(field => field.title.length));
  assert.ok(room >= 47);
  for (const field of fields) {
    assert.ok(field.description.length <= room, `${field.description.length} > ${room}: ${field.description}`);
    for (const label of field.enum) assert.ok(label.length <= 45, label);
  }
}

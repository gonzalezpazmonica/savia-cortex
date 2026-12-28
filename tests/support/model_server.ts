// The made-up model of model_command.mjs behind the chat format that local servers share, on 127.0.0.1.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { answerFor } from './model_command.mjs';

const STATUS: Record<string, number> = {'sign-in': 401, payment: 402, quota: 429, context: 400, down: 500};

export type Seen = {path: string; body: any; prompt: string};

export async function modelServer(mode: string, redirectTo?: string): Promise<{server: Server; endpoint: string; seen: Seen[];
    become: (mode: string) => void; close: () => Promise<void>}> {
  const seen: Seen[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const prompt = body.messages[0].content;
    seen.push({path: request.url!, body, prompt});
    if (mode === 'slow') return;
    if (mode === 'redirects') return void response.writeHead(307, {location: redirectTo}).end();
    if (mode === 'breaks') {
      response.writeHead(200, {'content-length': '5000'});
      return void response.write('{"choices":[', () => response.destroy());
    }
    const {text, problem} = answerFor(mode === 'fills-context' ? 'yes' : mode, prompt);
    if (problem in STATUS) return void response.writeHead(STATUS[problem]).end('{"error":"made up"}');
    response.writeHead(200, {'content-type': 'application/json'}).end(JSON.stringify({choices: [{index: 0,
      finish_reason: {cut: 'length', refuses: 'content_filter'}[problem as string] ?? 'stop',
      message: {role: 'assistant', content: text}}], usage: {prompt_tokens: mode === 'fills-context' ? 31_999 : 150, completion_tokens: 5}}));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  return {server, seen, endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/chat/completions`,
    become: next => { mode = next; },
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); })};
}

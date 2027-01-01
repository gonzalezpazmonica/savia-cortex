// Made-up model and assistant: fixed rules, no real model, nothing outside this machine. They exist to test the
// harness and the scoring, and their figures say NOTHING about how a model would do: both read the truth of the
// worlds.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Store } from '../../../src/store.ts';
import { currentNotes } from '../../../src/tidy_rules.ts';
import type { Assistant, Task } from './arnes.ts';
import { PERSON, worlds } from './mundos.ts';
import { questions } from './preguntas.ts';

const EXAM = JSON.parse(readFileSync(new URL('../../../src/model_exam_pairs.json', import.meta.url), 'utf8'));
const key = (a: string, b: string) => [a, b].sort().join('\n');

function truth() {
  const known = {same: new Set<string>(), contradiction: new Set<string>()};
  for (const kind of ['same', 'contradiction'] as const) for (const {yes} of EXAM[kind]) known[kind].add(key(yes[0], yes[1]));
  for (const world of worlds()) {
    const text = new Map(world.notes.map(note => [note.key, note.text]));
    for (const pair of world.pairs) {
      for (const kind of ['same', 'contradiction'] as const) if (pair[kind]) known[kind].add(key(text.get(pair.a)!, text.get(pair.b)!));
    }
  }
  return known;
}

let known: ReturnType<typeof truth> | undefined;

export function answerFor(prompt: string): string {
  known ??= truth();
  const code = /^Code: (\S+)$/m.exec(prompt)![1];
  const notes = JSON.parse(/^Notes: (.*)$/m.exec(prompt)![1]).notes;
  if (/^Which sentences would one note need/m.test(prompt)) {
    // All of the first note, and of the second the sentence with its own detail.
    const [first, second] = notes.map((note: any) => note.sentences as Array<{n: number; text: string}>);
    const detail = second.filter(sentence => /^(Se renueva|Lo custodia)/.test(sentence.text));
    return JSON.stringify({code, sentences: detail.length ? [...first, ...detail].map(sentence => sentence.n) : []});
  }
  const [a, b] = notes.map((note: any) => note.text as string);
  const kind = /contradict each other/.test(prompt) ? 'contradiction' : 'same';
  return JSON.stringify({code, answer: known[kind].has(key(a, b)) ? 'yes' : 'no'});
}

/** The made-up model behind a server of this very process. `got`: each request, as it arrived. */
export async function simulatedServer(got: (body: string) => void = () => {},
    answer: (prompt: string) => string = answerFor): Promise<{endpoint: string; close: () => void}> {
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8').on('data', chunk => { body += chunk; });
    request.on('end', () => {
      got(body);
      const content = answer(JSON.parse(body).messages[0].content);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({choices: [{finish_reason: 'stop', message: {content}}], usage: {prompt_tokens: 150, completion_tokens: 5}}));
    });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const {port} = server.address() as {port: number};
  return {endpoint: `http://127.0.0.1:${port}/v1/chat/completions`, close: () => { server.closeAllConnections(); server.close(); }};
}

// ---- the made-up assistant: it answers each question with every value of the notes that speak of what is asked ----

function notesOf(task: Task): string[] {
  if (task.notes) {
    return readdirSync(task.notes).filter(name => name.endsWith('.md')).map(name => readFileSync(join(task.notes!, name), 'utf8'));
  }
  const store = new Store(task.database, true);
  try { return currentNotes(store, {principal: PERSON, namespace: 'limpieza'}).map(note => note.text); } finally { store.close(); }
}

export function simulatedAssistant(): Assistant {
  return async task => {
    const consumption = {tokens: 1000, requests: 1, cost: 0.001};
    // It tidies nothing.
    if (task.phase === 'tidy') return {final: 'Hecho.', calls: 0, consumption};
    const notes = notesOf(task);
    // What it read reaches it as the result of a tool would.
    task.hear([{type: 'user', message: {content: notes.map(content => ({type: 'tool_result', content}))}}]);
    const respuestas = questions(task.world).map((question, i) => {
      const {place, name, alias, good, bad} = task.world.topics[i];
      const about = notes.filter(text => text.includes(place) && (text.includes(name) || text.includes(alias))).join('\n');
      const found = [...good, ...bad].filter(value => about.includes(value));
      return {id: question.id, valor: found.join(', ') || 'NADA', fuente: ''};
    });
    return {final: JSON.stringify({respuestas}), calls: 0, consumption};
  };
}

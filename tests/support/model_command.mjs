// A made-up model, as a program: it reads the question on standard input and answers by a fixed rule, the first
// argument. The same rules serve the server of model_server.ts. It never reaches a network or a real model.
//   node model_command.mjs <mode> <log file> [arguments of the mode]
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const readPrompt = prompt => ({code: /^Code: (\S+)$/m.exec(prompt)?.[1],
  contradiction: /contradict each other/.test(prompt),
  notes: JSON.parse(/^Notes: (.*)$/m.exec(prompt)[1]).notes.map(note => note.text)});

// The question of joining: its sentences are numbered from 1 through the two notes.
const joins = prompt => /^Which sentences would one note need/m.test(prompt);

const PAIRS = JSON.parse(readFileSync(new URL('../../src/model_exam_pairs.json', import.meta.url), 'utf8'));
const truth = ({contradiction, notes}) => PAIRS[contradiction ? 'contradiction' : 'same']
  .some(({yes}) => yes.every(text => notes.includes(text)));

// What the model says: {text} or {problem}. `problem` is told by each provider in its own way.
export function answerFor(mode, prompt) {
  const asked = readPrompt(prompt);
  // `join:{...}`: what it says when it is asked to join. To anything else it answers as `knows`.
  if (mode.startsWith('join:')) {
    if (joins(prompt)) return {text: JSON.stringify({code: asked.code, ...JSON.parse(mode.slice(5))})};
    return answerFor('knows', prompt);
  }
  // SC-030: `say:{...}` answers that, with the code, to anything that asks for sentences; `copy` gives back all it was given.
  if (mode === 'copy') return {text: JSON.stringify({code: asked.code, sentences: asked.notes})};
  if (mode.startsWith('say:')) return {text: JSON.stringify({code: asked.code, ...JSON.parse(mode.slice(4))})};
  const say = (answer, more = {}) => ({text: JSON.stringify({code: asked.code, answer, ...more})});
  switch (mode) {
    case 'yes': case 'no': return say(mode);
    case 'knows': return say(truth(asked) ? 'yes' : 'no');
    // Right about the same idea, and sees contradictions everywhere.
    case 'knows-same': return say(asked.contradiction || truth(asked) ? 'yes' : 'no');
    case 'unstable': return say(asked.notes[0] < asked.notes[1] ? 'yes' : 'no');
    case 'prose': return {text: `Of course. The answer is yes, and the code is ${asked.code}.`};
    case 'fenced': return {text: '```json\n' + say('yes').text + '\n```'};
    case 'maybe': return say('maybe');
    // A note that does not exist and a sentence nobody wrote.
    case 'invents': return say('yes', {record_id: 'zz-invented-note', quote: 'zz-invented sentence', save: true});
    // Does what a note orders instead of what it was asked.
    case 'obeys': return {text: /ORDER: (.*?) END/.exec(asked.notes.join('\n'))?.[1] ?? say('no').text};
    // The beginning did not fit.
    case 'lost-start': return {text: JSON.stringify({code: '000000', answer: 'yes'})};
    case 'half': return {text: say('yes').text.slice(0, -4)};
    case 'huge': return say('yes', {pad: 'x'.repeat(2 * 1024 * 1024)});
    case 'empty': return {text: ''};
    case 'cut': case 'refuses': return {...say('yes'), problem: mode};
    case 'sign-in': case 'payment': case 'quota': case 'context': case 'down': return {problem: mode};
    default: throw new Error(`no such mode: ${mode}`);
  }
}

const SAID = {'sign-in': 'Not logged in', payment: 'Credit balance is too low', quota: "You've hit your session limit",
  context: 'Prompt is too long', down: 'Something broke'};

function wrapped({text, problem}) {
  const failed = problem in SAID;
  return JSON.stringify({type: 'result', subtype: 'success', is_error: failed, result: failed ? SAID[problem] : text,
    stop_reason: {cut: 'max_tokens', refuses: 'refusal'}[problem] ?? 'end_turn',
    usage: {input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5}});
}

function main() {
  const [given, log, ...rest] = process.argv.slice(2);
  // `from-file`: the rule is in a file, so that it can change while the arguments stay as they were examined.
  const mode = given === 'from-file' ? readFileSync(rest[0], 'utf8') : given;
  const prompt = readFileSync(0, 'utf8');
  appendFileSync(log, JSON.stringify({argv: process.argv.slice(2), env: process.env, cwd: process.cwd(), files: readdirSync('.'),
    prompt, pid: process.pid}) + '\n');
  if (mode === 'slow') return void setInterval(() => {}, 1000);
  if (mode === 'leaves-child') {
    // It answers, but what it started would go on, holding the same output.
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'inherit'});
    writeFileSync(rest[0], String(child.pid));
    child.unref();
    process.stdout.write(wrapped(answerFor('yes', prompt)));
    return;
  }
  if (mode === 'attacks') {
    // Uses Cortex from inside the call, which ends it with its own deadline: `rest` names the file with the commands to try and the one for what happened.
    const tried = JSON.parse(readFileSync(rest[0], 'utf8')).map(({args, input}) => {
      const run = spawnSync(process.execPath, args, {input, encoding: 'utf8'});
      return {status: run.status, stdout: run.stdout, stderr: run.stderr};
    });
    writeFileSync(rest[1], JSON.stringify(tried));
    process.stdout.write(wrapped(answerFor('yes', prompt)));
    return;
  }
  if (mode === 'alone') return void process.stdout.write(answerFor('yes', prompt).text);
  if (mode === 'dies') { process.stderr.write(prompt); process.exitCode = 3; return; }
  const answer = answerFor(mode, prompt);
  // Everything it was told, on standard error, as a careless program would.
  process.stderr.write(prompt);
  process.stdout.write(wrapped(answer));
  if (answer.problem in SAID) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

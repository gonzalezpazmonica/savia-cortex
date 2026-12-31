// SC-018: what each person allows to leave for a language model. A file of their own, apart from the identity, named
// by CORTEX_MODEL_CONFIG. Without it there is no provider and no project is allowed.
// Contract: docs/contracts/egress-v0.md.
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { CortexError } from './errors.ts';

// `orden` runs a program the person already has, with its own session. `local` asks a server of this machine.
export type Provider = 'none' | 'orden' | 'local';
export type ModelConfig = {
  // Where it was read from; undefined when there is no file. The receipts are kept beside it.
  path: string | undefined;
  provider: Provider;
  model: string | null;
  // For `orden`: the program and its arguments, as a list. `{model}` in an argument stands for `model`.
  command: string | null;
  args: string[];
  // For `local`: the address, and how many tokens the server was started to hold.
  endpoint: string | null;
  context_tokens: number | null;
  deadline_seconds: number;
  allowed_projects: string[];
  max_calls_per_pass: number;
  max_calls_per_month: number;
  max_tokens_per_pass: number;
  max_tokens_per_month: number;
};

// How to reach the model. It is no part of the package.
export type Route = {model: string; deadline_ms: number} & (
  {provider: 'orden'; command: string; args: string[]} | {provider: 'local'; endpoint: string; context_tokens: number});

const KEYS = ['provider', 'model', 'command', 'args', 'endpoint', 'context_tokens', 'deadline_seconds', 'allowed_projects',
  'max_calls_per_pass', 'max_calls_per_month', 'max_tokens_per_pass', 'max_tokens_per_month'];
const LOOPBACK = ['127.0.0.1', '[::1]', 'localhost'];
const MAX_PROJECTS = 64;
const MAX_ARGS = 64;
const DEFAULT_DEADLINE_SECONDS = 120;

export const configPathFromEnv = () => process.env.CORTEX_MODEL_CONFIG || undefined;

const nothing = (): ModelConfig => ({path: undefined, provider: 'none', model: null, command: null, args: [],
  endpoint: null, context_tokens: null, deadline_seconds: DEFAULT_DEADLINE_SECONDS, allowed_projects: [],
  max_calls_per_pass: 0, max_calls_per_month: 0, max_tokens_per_pass: 0, max_tokens_per_month: 0});

// An error says which rule was broken and nothing of what the file holds: it may hold something pasted by mistake.
const invalid = (rule: string) => new CortexError('EGRESS_CONFIG_INVALID', `the model configuration is not valid: ${rule}`);

// The one name of the file, whatever link it was asked by: the receipts, and so what was used, are kept beside it.
// Undefined when there is no file.
export function realConfigPath(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw invalid('the file cannot be opened');
  }
}

// The content of the file, undefined when there is none.
function content(path: string): string | undefined {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw invalid('the file cannot be opened');
  }
  try {
    const file = fstatSync(fd);
    if (!file.isFile()) throw invalid('it is not a file');
    // By another name it would keep other receipts, and no real path tells the two apart.
    if (file.nlink !== 1) throw invalid('it has another hard link. Replace it with a plain copy of itself');
    if ((file.mode & 0o077) !== 0) {
      throw new CortexError('EGRESS_CONFIG_OPEN_TO_OTHERS', 'others can read or write the model configuration. Reserve it ' +
        'to its owner (chmod 600) and run the command again');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

function line(value: unknown, size: number, name: string): string {
  if (typeof value !== 'string' || !value.trim() || !value.isWellFormed() || Buffer.byteLength(value, 'utf8') > size ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) throw invalid(`${name} has to be one line of text`);
  return value;
}

function cap(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw invalid(`${name} has to be a whole number, 0 or more`);
  return value;
}

function between(value: unknown, min: number, max: number, name: string): number {
  if (cap(value, name) < min || (value as number) > max) throw invalid(`${name} has to be between ${min} and ${max}`);
  return value as number;
}

// Where a local model listens. It is shown to the person and kept in the receipts, so it can hold no key.
function endpointFrom(value: unknown): string {
  const text = line(value, 512, 'endpoint');
  let url;
  try { url = new URL(text); } catch { throw invalid('endpoint has to be a URL'); }
  if (url.username || url.password || url.search || url.hash) throw invalid('endpoint takes no user, password, query or fragment');
  if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.includes(url.hostname)) {
    throw invalid('a local provider takes only an address of this machine');
  }
  return text;
}

// An absolute path: nothing is looked for in PATH, and no shell reads it.
function commandFrom(value: unknown): string {
  const text = line(value, 1024, 'command');
  if (!isAbsolute(text)) throw invalid('command has to be the absolute path of a program');
  return text;
}

function argsFrom(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_ARGS) throw invalid('args has to be a list of arguments');
  return value.map(arg => arg === '' ? '' : line(arg, 4096, 'args'));
}

export function loadModelConfig(path: string | undefined = configPathFromEnv()): ModelConfig {
  if (path === undefined) return nothing();
  const file = realConfigPath(path);
  if (file === undefined) return nothing();
  const read = content(file);
  if (read === undefined) return nothing();
  let data: Record<string, unknown>;
  try { data = JSON.parse(read); } catch { throw invalid('it is not JSON'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid('it has to be one object');
  if (Object.keys(data).some(key => !KEYS.includes(key))) throw invalid(`it takes only these keys: ${KEYS.join(', ')}`);
  const provider = data.provider ?? 'none';
  if (provider !== 'none' && provider !== 'orden' && provider !== 'local') throw invalid('provider is none, orden or local');
  const projects = data.allowed_projects ?? [];
  if (!Array.isArray(projects) || projects.length > MAX_PROJECTS) throw invalid('allowed_projects has to be a list of names');
  const needed = provider !== 'none';
  // What belongs to the other provider would be ignored, and the person would believe it counts.
  for (const [owner, names] of [['orden', ['command', 'args']], ['local', ['endpoint', 'context_tokens']]] as const) {
    if (needed && provider !== owner && names.some(name => data[name] !== undefined)) {
      throw invalid(`${names.join(' and ')} go only with the provider ${owner}`);
    }
  }
  const given = <T>(name: string, read: (value: unknown, name: string) => T, otherwise: T, owner?: Provider): T =>
    (owner === undefined ? needed : provider === owner) || data[name] !== undefined ? read(data[name], name) : otherwise;
  return {path: file, provider,
    model: given<string | null>('model', value => line(value, 128, 'model'), null),
    command: given<string | null>('command', commandFrom, null, 'orden'),
    args: given('args', argsFrom, [], 'orden'),
    endpoint: given<string | null>('endpoint', endpointFrom, null, 'local'),
    context_tokens: given<number | null>('context_tokens', (value, name) => between(value, 1, 10_000_000, name), null, 'local'),
    deadline_seconds: data.deadline_seconds === undefined ? DEFAULT_DEADLINE_SECONDS :
      between(data.deadline_seconds, 1, 3600, 'deadline_seconds'),
    allowed_projects: [...new Set(projects.map(name => line(name, 128, 'allowed_projects')))],
    max_calls_per_pass: given('max_calls_per_pass', cap, 0), max_calls_per_month: given('max_calls_per_month', cap, 0),
    max_tokens_per_pass: given('max_tokens_per_pass', cap, 0), max_tokens_per_month: given('max_tokens_per_month', cap, 0)};
}

// What the person is shown as the destination, and what the receipts keep: the program or the address.
export const destinationOf = (config: ModelConfig) => config.command ?? config.endpoint;

// ---- The permit to call. Only the way out gives one, after its last look; the part that reaches the model spends
// it, so nothing calls a model without passing by there, nor more times than were counted.

const permits = new WeakMap<Route, number>();

export function permittedRoute(config: ModelConfig, calls: number): Route {
  const base = {model: config.model!, deadline_ms: config.deadline_seconds * 1000};
  const route: Route = config.provider === 'orden' ?
    {...base, provider: 'orden', command: config.command!, args: config.args.map(arg => arg.replaceAll('{model}', () => config.model!))} :
    {...base, provider: 'local', endpoint: config.endpoint!, context_tokens: config.context_tokens!};
  permits.set(route, calls);
  return route;
}

export function takeCall(route: Route): boolean {
  const left = permits.get(route) ?? 0;
  if (left > 0) permits.set(route, left - 1);
  return left > 0;
}

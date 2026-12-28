// SC-018: what each person allows to leave for a language model. A file of their own, apart from the identity, named
// by CORTEX_MODEL_CONFIG. Without it there is no provider and no project is allowed.
// Contract: docs/contracts/egress-v0.md.
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { CortexError } from './errors.ts';

export type Provider = 'none' | 'anthropic' | 'local';
export type ModelConfig = {
  // Where it was read from; undefined when there is no file. The receipts are kept beside it.
  path: string | undefined;
  provider: Provider;
  model: string | null;
  endpoint: string | null;
  allowed_projects: string[];
  max_tokens_per_pass: number;
  max_tokens_per_month: number;
  // Where the access key is. Cortex names it and never reads it.
  key_env?: string;
  key_file?: string;
};

const KEYS = ['provider', 'model', 'endpoint', 'allowed_projects', 'max_tokens_per_pass', 'max_tokens_per_month',
  'key_env', 'key_file'];
const LOOPBACK = ['127.0.0.1', '[::1]', 'localhost'];
const MAX_PROJECTS = 64;

export const configPathFromEnv = () => process.env.CORTEX_MODEL_CONFIG || undefined;

const nothing = (): ModelConfig => ({path: undefined, provider: 'none', model: null, endpoint: null, allowed_projects: [],
  max_tokens_per_pass: 0, max_tokens_per_month: 0});

// An error says which rule was broken and nothing of what the file holds: it may hold a key pasted by mistake.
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

// Where the notes would be sent. It is shown to the person and kept in the receipts, so it can hold no key.
function endpointFrom(value: unknown, provider: Provider): string {
  const text = line(value, 512, 'endpoint');
  let url;
  try { url = new URL(text); } catch { throw invalid('endpoint has to be a URL'); }
  if (url.username || url.password || url.search || url.hash) throw invalid('endpoint takes no user, password, query or fragment');
  if (provider === 'local') {
    if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK.includes(url.hostname)) {
      throw invalid('a local provider takes only an address of this machine');
    }
  } else if (url.protocol !== 'https:') throw invalid('endpoint has to use https');
  return text;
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
  if (provider !== 'none' && provider !== 'anthropic' && provider !== 'local') throw invalid('provider is none, anthropic or local');
  const projects = data.allowed_projects ?? [];
  if (!Array.isArray(projects) || projects.length > MAX_PROJECTS) throw invalid('allowed_projects has to be a list of names');
  const needed = provider !== 'none';
  const {key_env, key_file} = data;
  if (key_env !== undefined && (typeof key_env !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key_env))) {
    throw invalid('key_env is the name of an environment variable, never the key');
  }
  if (key_file !== undefined && !isAbsolute(line(key_file, 1024, 'key_file'))) throw invalid('key_file has to be an absolute path');
  if (key_env !== undefined && key_file !== undefined) throw invalid('give key_env or key_file, not both');
  return {path: file, provider,
    model: needed || data.model !== undefined ? line(data.model, 128, 'model') : null,
    endpoint: needed || data.endpoint !== undefined ? endpointFrom(data.endpoint, provider) : null,
    allowed_projects: [...new Set(projects.map(name => line(name, 128, 'allowed_projects')))],
    max_tokens_per_pass: needed || data.max_tokens_per_pass !== undefined ? cap(data.max_tokens_per_pass, 'max_tokens_per_pass') : 0,
    max_tokens_per_month: needed || data.max_tokens_per_month !== undefined ? cap(data.max_tokens_per_month, 'max_tokens_per_month') : 0,
    ...(key_env !== undefined && {key_env: key_env as string}), ...(key_file !== undefined && {key_file: key_file as string})};
}

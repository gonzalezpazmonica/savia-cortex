// Prepares a session of the review by batches (PREREGISTRO.md): a throwaway database and tray with the 24 cards, in a new
// folder under the temporary directory, and what opens Claude Code there with only this server. It opens nothing itself.
//
//   node --experimental-strip-types research/prototypes/revisar-lotes/preparar.ts
//
// The same file, with `servidor`, stands between the client and `src/mcp.ts`: it passes every byte on as it is and notes down
// the tidy forms and their answers, which the tray does not keep (what was left for later, what was opened, how long).
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { ProposalStore } from '../../../src/proposal_store.ts';
import { Store } from '../../../src/store.ts';
import { type Kind, type Reason, TidyStore } from '../../../src/tidy_store.ts';

export const SELF = fileURLToPath(import.meta.url);
export const CARDS = fileURLToPath(new URL('tarjetas.json', import.meta.url));
export const PREREGISTRATION = fileURLToPath(new URL('PREREGISTRO.md', import.meta.url));
const SERVER = fileURLToPath(new URL('../../../src/mcp.ts', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];
export const SCOPE = {principal: 'revision', namespace: 'revision'};
export const NAME = 'cortex-revision';

export type Note = {texto: string; origen: string; observada: string};
export type ReviewCard = {id: string; tipo: Kind; motivo: Reason; mala: string | null; correctas: string[]; notas: Note[]};
export const readCards = (): ReviewCard[] => JSON.parse(readFileSync(CARDS, 'utf8')).tarjetas;
export const fingerprint = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

const ASSISTANT = 'Estás ayudando a una persona a revisar la limpieza pendiente de su memoria. Enseña cada lote con las notas tal cual, ' +
  'sin resumirlas. No opines sobre qué respuesta dar, no compares las notas ni señales nada en ellas, aunque te lo pidan: decide la persona. ' +
  'Al acabar un lote, ofrece el siguiente tipo que tenga propuestas.';

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

function prepare() {
  process.umask(0o077);
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'cortex-revisar-')));
  const state = join(dir, 'state');
  mkdirSync(state);
  // Before any store is opened: the key and the mirror of this session stay in its folder.
  process.env.CORTEX_STATE_DIR = state;
  const file = (name: string) => join(dir, name);
  const scope = file('scope.json'), database = file('cortex.sqlite'), proposals = file('proposals.sqlite'), log = file('registro.jsonl');
  writeFileSync(scope, JSON.stringify(SCOPE));

  const main = new Store(database);
  const ids: Record<string, string> = {};
  try {
    new ProposalStore(proposals, {mainPath: database}).close();
    const tray = new TidyStore(proposals, {mainPath: database});
    try {
      for (const card of readCards()) {
        const notes = card.notas.map(note => {
          const {record_id} = main.execute(SCOPE, 'observe', {text: note.texto, source_ref: note.origen,
            observed_at: `${note.observada}T09:00:00Z`, idempotency_key: randomUUID()}) as {record_id: string};
          return {record_id, version: 1};
        });
        const source = card.tipo === 'similar' || card.tipo === 'past_date' ? 'rule' : {model: 'modelo-inventado'};
        const {added} = tray.propose(main, SCOPE, source, [{kind: card.tipo, reason: card.motivo, notes}]);
        if (added.length !== 1) throw new Error(`La bandeja no ha admitido la tarjeta ${card.id}.`);
        ids[added[0]!] = card.id;
      }
    } finally {
      tray.close();
    }
  } finally {
    main.close();
  }

  writeFileSync(file('sesion.json'), JSON.stringify({creada: new Date().toISOString(), huella_tarjetas: fingerprint(CARDS),
    huella_prerregistro: fingerprint(PREREGISTRATION), propuestas: ids}, null, 2) + '\n');
  const config = file('mcp.json');
  writeFileSync(config, JSON.stringify({mcpServers: {[NAME]: {command: process.execPath,
    args: [...FLAGS, SELF, 'servidor', log, scope, database, '--proposals', proposals, '--form', '--tidy'],
    env: {CORTEX_STATE_DIR: state}}}}, null, 2) + '\n');
  // No user settings, no memory of the person, no other server and no tool but Cortex: the assistant cannot read any file.
  const launch = ['claude', '--strict-mcp-config', '--mcp-config', quote(config), '--setting-sources project,local', '--tools ""',
    '--allowedTools', `mcp__${NAME}`, '--append-system-prompt', quote(ASSISTANT)].join(' ');
  writeFileSync(file('abrir.sh'), `#!/usr/bin/env bash\ncd ${quote(dir)} || exit 1\nexport CORTEX_STATE_DIR=${quote(state)}\n` +
    `export CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 CLAUDE_CODE_DISABLE_CLAUDE_MDS=1\nexec ${launch}\n`);

  process.stdout.write(`Preparado con datos inventados en ${dir}\n\n` +
    `Para revisar:        bash ${quote(file('abrir.sh'))}\n` +
    `Al terminar:         node --experimental-strip-types ${quote(fileURLToPath(new URL('puntuar.ts', import.meta.url)))} ${quote(dir)}\n` +
    `Configuración (MCP): ${config}\n`);
}

// What is noted down: the forms Cortex shows, what comes back from them and what each call of the tidy tools ends with.
function serve(log: string, args: string[]) {
  const child = spawn(process.execPath, [...FLAGS, SERVER, ...args], {stdio: ['pipe', 'pipe', 'inherit']});
  const forms = new Set<unknown>(), calls = new Map<unknown, string>();
  const note = (entry: object) => appendFileSync(log, JSON.stringify({t: Date.now(), ...entry}) + '\n', {mode: 0o600});
  const lines = (seen: (message: any) => void) => {
    const decoder = new StringDecoder('utf8');
    let rest = '';
    return (chunk: Buffer) => {
      const parts = (rest + decoder.write(chunk)).split('\n');
      rest = parts.pop()!;
      for (const part of parts) {
        // A line that cannot be noted down still reaches the other side: the record never stops the session.
        try { seen(JSON.parse(part)); } catch { /* not noted */ }
      }
    };
  };
  const fromClient = lines(message => {
    if (message.method === 'tools/call' && String(message.params?.name).startsWith('cortex_tidy_')) calls.set(message.id, message.params.name);
    else if (message.method === undefined && forms.delete(message.id)) note({answered: message.id, result: message.result ?? null});
  });
  const fromServer = lines(message => {
    if (message.method === 'elicitation/create') {
      forms.add(message.id);
      note({form: message.id, params: message.params});
    } else if (message.method === undefined && calls.has(message.id)) {
      const tool = calls.get(message.id)!;
      calls.delete(message.id);
      if (tool !== 'cortex_tidy_batch') note({tool, data: message.result?.structuredContent?.data ?? null});
    }
  });
  process.stdin.on('data', chunk => { fromClient(chunk); child.stdin.write(chunk); });
  process.stdin.on('end', () => child.stdin.end());
  child.stdout.on('data', chunk => { fromServer(chunk); process.stdout.write(chunk); });
  child.stdin.on('error', () => {});
  process.stdout.on('error', () => child.stdin.end());
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => child.kill(signal));
  child.on('close', code => process.exit(code ?? 1));
}

if (process.argv[1] === SELF) {
  const [verb, log, ...args] = process.argv.slice(2);
  if (verb === undefined) prepare();
  else if (verb === 'servidor' && log) serve(log, args);
  else {
    process.stderr.write('Uso: node --experimental-strip-types preparar.ts\n');
    process.exitCode = 2;
  }
}

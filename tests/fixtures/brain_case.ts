// An invented workshop, used by tests/brain_case.test.ts and scripts/demo_brain_case.ts. It goes through the public
// doors only: the `cortex` command and the MCP server. Nothing here imports a function of src/.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export type Json = Record<string, any>;
const root = fileURLToPath(new URL('../..', import.meta.url));
const FLAGS = ['--disable-warning=ExperimentalWarning', '--experimental-strip-types'];

// Invented phrases, each only in notes that will be withdrawn: none of them may be read afterwards.
export const PHRASE = 'farol-cobalto-mandarina';
export const OTHER_PHRASE = 'grulla-ambar-setenta';

// The bench test is the origin that the shift summary and the sign copy. The supplier's sheet is on its own.
export const NOTES = {
  ensayo: {source_ref: 'banco:ensayo-2', text: `Ensayo del banco: con roble seco la sierra admite un avance de 9 metros por minuto sin quemar el canto. Lote ${PHRASE}.`},
  resumen: {source_ref: 'turno:resumen', text: `Resumen del turno, copiado del ensayo: la sierra admite con roble un avance de 9 metros por minuto. Lote ${PHRASE}.`},
  cartel: {source_ref: 'taller:cartel', text: `Cartel junto a la sierra, copiado del ensayo: roble, avance de 9 metros por minuto. Lote ${PHRASE}.`},
  proveedor: {source_ref: 'proveedor:ficha', text: `Ficha del disco: en roble seco recomienda para la sierra un avance de hasta 9 metros por minuto. Referencia ${OTHER_PHRASE}.`},
  noche: {source_ref: 'turno:noche', text: 'El turno de noche discrepa: con roble, a 9 metros por minuto de avance, la sierra dejó marcas de quemado.'},
  norma: {source_ref: 'taller:norma', text: 'Norma del taller: en cortes rápidos de roble la sierra lleva puesto el protector.'},
  ajuste: {source_ref: 'decision:ajuste', text: 'Decisión: en los tableros de roble, ajustar la sierra a un avance de 9 metros por minuto.'},
  protector: {source_ref: 'decision:protector', text: 'Decisión: mantener el protector de la sierra al cortar roble con avance rápido.'},
} as const;
export type Name = keyof typeof NOTES;
export const NAMES = Object.keys(NOTES) as Name[];

export const CONCLUSION = 'La sierra admite con roble seco un avance de 9 metros por minuto';
// A sentence taken from the bench test: it has to go with it.
export const QUOTE = `El lote bueno es ${PHRASE}`;
export const INTENT = '¿a qué avance pongo la sierra para el roble?';
export const ASK = {intent: INTENT, max_bytes: 32768};

export type Ran = {status: number | null; stdout: string; stderr: string};

function environment(state: string): Record<string, string> {
  const env = {...process.env, CORTEX_STATE_DIR: state} as Record<string, string>;
  for (const name of ['CORTEX_PROPOSALS_DB', 'CORTEX_RESTORE_WAIT_MS', 'CORTEX_WITHDRAWAL_WATERMARK']) delete env[name];
  return env;
}

/**
 * The workshop inside `dir`: its database and its Cortex state, nothing outside. `keep` leaves notes out, as if the
 * workshop had never had them: the twin that a workshop after a withdrawal has to read like.
 */
export function workshop(dir: string, keep: readonly Name[] = NAMES) {
  const scope = join(dir, 'scope.json');
  const database = join(dir, 'taller.sqlite');
  const env = environment(join(dir, 'state'));
  writeFileSync(scope, JSON.stringify({principal: 'aprendiz', namespace: 'taller'}), {mode: 0o600});

  const cli = (args: string[], input?: Json | string, extra: Record<string, string> = {}): Ran => {
    const done = spawnSync(process.execPath, [...FLAGS, 'src/cli.ts', ...args], {cwd: root, encoding: 'utf8',
      env: {...env, ...extra}, input: input === undefined ? '' : typeof input === 'string' ? input : JSON.stringify(input)});
    return {status: done.status, stdout: done.stdout, stderr: done.stderr};
  };
  const ok = (args: string[], input?: Json | string, extra: Record<string, string> = {}): Json => {
    const done = cli(args, input, extra);
    if (done.status !== 0) throw new Error(`cortex ${args[0]} ${args[1] ?? ''}: ${done.stderr}`);
    return JSON.parse(done.stdout);
  };

  let key = 0;
  const ids = {} as Record<Name, string>;
  for (const [i, name] of NAMES.entries()) {
    if (!keep.includes(name)) continue;
    ids[name] = ok(['observe', scope, database], {idempotency_key: `nota-${++key}`,
      observed_at: `2026-12-0${i + 1}T10:00:00.000Z`, ...NOTES[name]}).record_id;
  }

  const held = (names: Name[]) => names.filter(name => keep.includes(name));
  const add = (claim: Json) => ok(['claims', 'add', scope, database, '--json'], {idempotency_key: `afirmacion-${++key}`, ...claim})
    .claim_id as string;
  const conclusion = add({statement: CONCLUSION, threshold: 2,
    support: held(['ensayo', 'resumen', 'cartel', 'proveedor']).map(name => ({record_id: ids[name],
      ...(name === 'proveedor' ? {group: 'proveedor'} : name === 'ensayo' ? {group: 'banco'} : {derived_from: ids.ensayo})})),
    contradiction: [{record_id: ids.noche, group: 'noche'}]});
  const quote = keep.includes('ensayo') ? add({statement: QUOTE, threshold: 1,
    support: [{record_id: ids.ensayo, group: 'banco'}], statement_from: [ids.ensayo]}) : undefined;

  // One decision rests on the conclusion alone. The other has a second, independent ground: the rule of the shop.
  const depends = (dependent: string, condition: string, group?: string) =>
    ok(['depends', 'add', scope, database, dependent, condition, ...(group ? ['--group', group] : []), '--json']);
  depends(ids.ajuste, conclusion);
  depends(ids.protector, conclusion, 'ensayos');
  depends(ids.protector, ids.norma, 'norma');

  const revoke = (name: Name) => ok(['revoke', scope, database],
    {record_id: ids[name], expected_version: 1, reason: 'invented', idempotency_key: `retirada-${++key}`});

  return {dir, scope, database, ids, conclusion, quote, cli, ok, revoke, assistant: () => assistant(scope, database, env)};
}
export type Workshop = ReturnType<typeof workshop>;

/** An assistant in its own process: an MCP server on the database, and a client with nothing else to go on. */
export async function assistant(scope: string, database: string, env: Record<string, string>) {
  const client = new Client({name: 'taller-assistant', version: '1.0.0'});
  const transport = new StdioClientTransport({command: process.execPath, cwd: root, stderr: 'pipe',
    args: [...FLAGS, 'src/mcp.ts', scope, database], env});
  let said = '';
  transport.stderr?.on('data', chunk => { said += String(chunk); });
  await client.connect(transport);
  // The SDK client checks each reply against the output schema that was listed.
  await client.listTools();
  const raw = async (name: string, args: Json) => await client.callTool({name, arguments: args}) as Json;
  const call = async (name: string, args: Json): Promise<Json> => {
    const reply = await raw(name, args);
    if (reply.isError) throw new Error(`${name}: ${reply.content[0].text}`);
    return reply.structuredContent.data;
  };
  return {raw, call, stderr: () => said, close: () => client.close()};
}
export type Assistant = Awaited<ReturnType<typeof assistant>>;

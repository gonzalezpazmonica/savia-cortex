// SC-030, `cortex perceive`: the notice of what would leave, and with a yes to it, the proposals that come of it.
import { existsSync } from 'node:fs';
import { calls, describeDestination, oneLine } from './egress_cli.ts';
import { configPathFromEnv } from './egress_config.ts';
import { CortexError } from './errors.ts';
import { alreadyProposed, DEFAULT_MAX, MAX_MAX, perceive, type Perceived, preparePerceive, type Prepared, unavailable, type Where } from './perceive.ts';
import { shellQuote, visible } from './proposal_view.ts';

const USAGE = `Usage: cortex perceive <file> <scope.json> <database> <proposal-store> --project <project> [--max <1-${MAX_MAX}>] [--huella <fingerprint>]
`;

function parse(argv: string[]): {where: Where; yes?: string} | undefined {
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) positional.push(argv[i]);
    else if (['--project', '--max', '--huella'].includes(argv[i]) && !options.has(argv[i]) && argv[i + 1]) options.set(argv[i], argv[++i]);
    else return undefined;
  }
  const [file, scopePath, database, proposals] = positional;
  const project = options.get('--project');
  const max = options.get('--max') ?? String(DEFAULT_MAX);
  if (positional.length !== 4 || project === undefined || !/^[1-9]\d?$/.test(max) || Number(max) > MAX_MAX) return undefined;
  return {where: {configPath: configPathFromEnv(), file, scopePath, database, proposals, project, max: Number(max)},
    yes: options.get('--huella')};
}

const left = ({secret, withdrawn, too_long}: Prepared['out']) => [
  ...(secret > 0 ? [`No salen ni se proponen, por parecer una contraseña o clave: ${secret}.`] : []),
  ...(withdrawn > 0 ? [`No salen ni se proponen, por retiradas antes: ${withdrawn}.`] : []),
  ...(too_long > 0 ? [`No salen, por demasiado largas: ${too_long}.`] : [])];

const REPEATED = 'De este fichero, tal como está, ya se propuso: no se vuelve a enviar ni se añade nada.';
const listing = (where: Where) =>
  `Para ver las propuestas: cortex proposals list ${[where.scopePath, where.database, where.proposals].map(shellQuote).join(' ')}`;

function noticeText({notice, packs, out}: Prepared): string {
  const all = packs.flat();
  if (all.length === 0) return ['No hay ninguna frase que enviar. No ha salido nada.', ...left(out), ''].join('\n');
  const bytes = all.reduce((total, text) => total + Buffer.byteLength(text, 'utf8'), 0);
  return [`Van a salir ${all.length} frases del fichero (${bytes} bytes), en ${calls(notice.calls)}, unos ${notice.estimated_tokens} tokens (estimados, sin contar la respuesta).`,
    `Destino: ${describeDestination(notice)}`, `Modelo: ${oneLine(notice.model)}`, `Proyecto: ${oneLine(notice.project)}`,
    'Esto es lo que sale:', ...all.map(text => `  | ${visible(text, true).shown}`), ...left(out),
    `Huella de este aviso: ${notice.fingerprint}`,
    'Todavía no se ha enviado nada. Para decir que sí, repite la orden añadiendo --huella y esa huella.', ''].join('\n');
}

// No text of what was dropped: only how many, and of which class.
function doneText({added, out, notice, sent, unusable, stopped}: Perceived, where: Where): string {
  const classes: Array<[number, string]> = [[out.not_in_text, 'descartadas por no estar en el texto'],
    [out.part, 'por ir en la misma línea que otra frase, sin un final claro'], [out.withdrawn, 'retiradas antes'],
    [out.secret, 'por parecer una contraseña o clave'], [out.too_long, 'demasiado largas'], [out.kept, 'ya guardadas'],
    [out.waiting, 'ya esperando respuesta'], [out.answered, 'ya contestadas'], [out.over_max, `fuera por el tope de ${where.max}`],
    [out.no_room, 'sin sitio en la cola de propuestas']];
  return [`Propuestas nuevas: ${added}. Nada se ha guardado: esperan tu sí.`,
    ...classes.filter(([n]) => n > 0).map(([n, name]) => `No se proponen, ${name}: ${n}.`),
    ...(unusable > 0 ? [`Respuestas del modelo que no servían: ${unusable}.`] : []),
    ...(stopped !== null ? [`Se ha parado antes de acabar (${stopped}). Lo propuesto se queda.`] : []),
    `Salieron ${sent.bytes} bytes de texto, en ${calls(sent.calls)}, hacia ${describeDestination(notice)}, modelo ${oneLine(notice.model)}. Recibos: cortex salida recibos`,
    ...(sent.unsure > 0 ? [`Además no se sabe si salieron ${sent.unsure} bytes de una llamada que se cortó.`] : []),
    listing(where), ''].join('\n');
}

const ENDING = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

export async function perceiveCommand(argv: string[]) {
  const args = parse(argv);
  if (!args) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }
  const {where, yes} = args;
  const missing = unavailable(where);
  if (missing !== undefined) {
    process.stderr.write(`No disponible: ${missing}\n`);
    process.exitCode = 1;
    return;
  }
  if (!existsSync(where.database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
  // With or without a yes: there is nothing to say yes to.
  if (alreadyProposed(where)) {
    process.stdout.write(`${REPEATED}\n${listing(where)}\n`);
    return;
  }
  if (yes === undefined) {
    process.stdout.write(noticeText(preparePerceive(where)));
    return;
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  // The program of the model has a group of its own: whatever ends Cortex has to end it.
  for (const signal of ENDING) process.once(signal, cancel);
  try {
    const done = await perceive(where, yes, stop.signal);
    process.stdout.write(doneText(done, where));
    if (done.stopped !== null) process.exitCode = 1;
  } finally {
    for (const signal of ENDING) process.off(signal, cancel);
  }
}

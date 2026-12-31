// SC-018, `cortex salida`: what would leave for the language model of this person, and the receipts of what did.
// It sends nothing. Contract: docs/contracts/egress-v0.md.
import { prepareNotice, type Notice, readReceipts, type Receipt } from './egress.ts';
import { configPathFromEnv } from './egress_config.ts';
import { visible } from './proposal_view.ts';

const USAGE = `Usage: cortex salida aviso <scope.json> <database> [--without <record_id>]... [--json]
       cortex salida recibos [--json]
`;

// JSON.stringify leaves direction and invisible characters as they are; escaped, the value parses the same.
export const safeJson = (value: unknown) => JSON.stringify(value).replace(/[\u007f-\u009f\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu,
  found => Array.from({length: found.length}, (_, i) => '\\u' + found.charCodeAt(i).toString(16).padStart(4, '0')).join(''));
export const oneLine = (value: string) => visible(value, true).shown;
const quoted = (text: string) => visible(text).shown.split('\n').map(line => `  | ${line}`).join('\n');
export const calls = (n: number) => n === 1 ? '1 llamada' : `${n} llamadas`;
const notes = (n: number) => n === 1 ? '1 nota' : `${n} notas`;

// The program with its arguments, one by one and quoted, or the address.
export const describeDestination = ({destination, args, provider}: {destination: string | null; args: string[]; provider: string}) =>
  `${oneLine(destination!)}${args.map(arg => ' ' + oneLine(JSON.stringify(arg))).join('')} (${provider})`;

function describeNotice(notice: Notice): string {
  if (notice.provider === 'none') return 'No hay ningún modelo configurado. No sale ninguna nota.\n';
  const where = `Destino: ${describeDestination(notice)}\nModelo: ${oneLine(notice.model!)}\n` +
    `Proyectos permitidos: ${notice.projects.map(oneLine).join(', ') || 'ninguno'}\n`;
  if (notice.notes.length === 0) return `No sale ninguna nota.\n${where}`;
  return [`Saldrían ${notes(notice.notes.length)}, en ${calls(notice.calls)}, unos ${notice.estimated_tokens} tokens (estimados).`, where.trimEnd(),
    ...notice.notes.map((note, i) => `\n${i + 1}. ${oneLine(note.record_id)}  proyecto ${oneLine(note.project)}\n${quoted(note.text)}`),
    '\nPara quitar una nota de la lista: --without <identificador>. De cada nota saldría solo su texto, con un número.',
    `Huella de este aviso: ${notice.fingerprint}`,
    'Esta orden no envía nada.', ''].join('\n');
}

const ENDS = {sent: 'salió', failed: 'falló', unknown: 'no se sabe si salió'} as const;

function describeReceipts(receipts: Receipt[]): string {
  if (receipts.length === 0) return 'No hay ningún recibo.\n';
  return receipts.map(receipt => `${oneLine(receipt.at)}  ${ENDS[receipt.outcome]}: ` +
    `${receipt.purpose === 'exam' ? 'examen del modelo, sin notas' : receipt.purpose === 'file' ? 'texto de un fichero, sin notas' :
      notes(receipt.record_ids.length)}, ${calls(receipt.calls)}, hacia ` +
    `${oneLine(receipt.destination)} (${oneLine(receipt.model)}). ` + (receipt.usage === 'UNKNOWN' ?
      `Uso no declarado; se cuentan ${receipt.estimated_tokens} tokens estimados.` :
      `Uso declarado: ${receipt.usage.input_tokens} de entrada y ${receipt.usage.output_tokens} de salida.`) +
    (receipt.purpose !== 'notes' ? '\n' : `\n  Notas: ${receipt.record_ids.map(oneLine).join(', ')}\n`)).join('');
}

export function salidaCommand(argv: string[]) {
  const positional: string[] = [];
  const without: string[] = [];
  let json = false, bad = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json' && !json) json = true;
    else if (argv[i] === '--without' && argv[i + 1]) without.push(argv[++i]);
    else if (argv[i].startsWith('--')) bad = true;
    else positional.push(argv[i]);
  }
  const [verb, scopePath, database] = positional;
  const print = (data: object, human: () => string) =>
    process.stdout.write(json ? safeJson({schema_version: 1, ...data}) + '\n' : human());
  if (!bad && verb === 'aviso' && positional.length === 3) {
    const notice = prepareNotice({configPath: configPathFromEnv(), scopePath, database, without});
    print(notice, () => describeNotice(notice));
  } else if (!bad && verb === 'recibos' && positional.length === 1 && without.length === 0) {
    const receipts = readReceipts(configPathFromEnv());
    print({receipts}, () => describeReceipts(receipts));
  } else {
    process.stderr.write(USAGE);
    process.exitCode = 2;
  }
}

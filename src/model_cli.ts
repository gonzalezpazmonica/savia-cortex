// SC-022, `cortex modelo`: examines the language model of this person, once they say yes, and says what it may propose.
import { createInterface } from 'node:readline';
import { calls, describeDestination, oneLine, safeJson } from './egress_cli.ts';
import { configPathFromEnv, destinationOf, loadModelConfig } from './egress_config.ts';
import { examNotice, type Kind, KINDS, type Result, standing, type Stopped, takeExam } from './model_exam.ts';

const USAGE = `Usage: cortex modelo ver [--json]
       cortex modelo examinar
`;

const KIND_NAMES: Record<Kind, string> = {same: 'misma idea', contradiction: 'contradicción'};

const describeResult = (kind: Kind, {passed, to_find, found, bad, unstable, unusable}: Result) =>
  `  ${KIND_NAMES[kind]}: ${passed ? 'aprobado' : 'suspenso'}. Encontró ${found} de ${to_find}; propuestas malas: ${bad}; ` +
  `parejas en las que cambió de respuesta: ${unstable}; respuestas que no sirven: ${unusable}.\n`;

function ver(json: boolean) {
  const config = loadModelConfig(configPathFromEnv());
  const now = standing(configPathFromEnv());
  const destination = destinationOf(config);
  if (json) {
    process.stdout.write(safeJson({schema_version: 1, provider: config.provider, model: config.model, destination, args: config.args, ...now}) + '\n');
    return;
  }
  if (now.status === 'NOT_CONFIGURED') {
    process.stdout.write('No hay ningún modelo configurado. No se propone nada con un modelo; lo demás funciona igual.\n');
    return;
  }
  const allowed = KINDS.filter(kind => now.may_propose[kind]).map(kind => KIND_NAMES[kind]);
  process.stdout.write(`Modelo: ${oneLine(config.model!)}\nDestino: ${describeDestination({...config, destination})}\n` + {
    NOT_EXAMINED: 'Examen: sin hacer.\n',
    OUTDATED: `Examen: el del ${oneLine(now.at ?? '')} ya no vale, porque ha cambiado el modelo, el destino o el propio examen.\n`,
    EXAMINED: `Examen: hecho el ${oneLine(now.at ?? '')}.\n`,
  }[now.status] + (now.status === 'EXAMINED' ? KINDS.map(kind => describeResult(kind, now.results![kind])).join('') : '') +
    `Puede proponer: ${allowed.join(' y ') || 'nada'}.\n` + (now.status === 'EXAMINED' ? '' : 'Para examinarlo: cortex modelo examinar\n'));
}

// One line of the standard input. Whatever is not a yes, also the end of the input, is a no.
async function saysYes(): Promise<boolean> {
  const lines = createInterface({input: process.stdin});
  try {
    for await (const line of lines) return /^s[ií]$/i.test(line.trim().normalize('NFC'));
    return false;
  } finally {
    lines.close();
    process.stdin.unref?.();
  }
}

const STOPPED: Record<Stopped['state'], string> = {
  AUTH_REQUIRED: 'el modelo pide iniciar sesión', ENTITLEMENT_DENIED: 'el modelo no lo permite o pide un pago',
  QUOTA_EXHAUSTED: 'se ha agotado la cuota', BUDGET_EXCEEDED: 'el texto no cabe en context_tokens',
  PROVIDER_UNAVAILABLE: 'el modelo no responde', POLICY_DENIED: 'el modelo se niega', INVALID_OUTPUT: 'la respuesta no sirve',
  CANCELLED: 'se ha cancelado o ha pasado el plazo',
};

const ENDING = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGQUIT'] as const;

async function examinar() {
  const notice = examNotice(configPathFromEnv());
  process.stdout.write(`Examen del modelo ${oneLine(notice.model)}\nDestino: ${describeDestination(notice)}\n` +
    `Se harán ${calls(notice.calls)}, una detrás de otra, de unos ${Math.ceil(notice.estimated_tokens / notice.calls)} tokens cada una; ` +
    `en total, unos ${notice.estimated_tokens} (estimados, sin contar la respuesta).\n` +
    'Solo se envían parejas de frases inventadas que trae Cortex. No sale ninguna nota tuya.\n' +
    'Con una suscripción esto gasta cuota. El programa puede añadir instrucciones suyas, que aquí no se cuentan.\n' +
    '¿Lo examino? Escribe «sí» para empezar: ');
  if (!await saysYes()) {
    process.stdout.write('\nNo se ha enviado nada.\n');
    process.exitCode = 1;
    return;
  }
  const stop = new AbortController();
  const cancel = () => stop.abort();
  // The program has a group of its own: whatever ends Cortex has to end it. Also a terminal that closes.
  for (const signal of ENDING) process.once(signal, cancel);
  try {
    const done = await takeExam({configPath: configPathFromEnv(), yes: notice.fingerprint, signal: stop.signal,
      progress: n => { if (n % 20 === 0) process.stderr.write(`${n} de ${notice.calls}\n`); }});
    if (done.receipt_incomplete) process.stderr.write('El recibo ha quedado a medias: no se ha podido escribir su final.\n');
    if (done.stopped) {
      process.stdout.write(`\nEl examen se ha parado (${done.stopped.state}): ${STOPPED[done.stopped.state]}. No cambia lo que el modelo podía proponer.\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write('\nResultado:\n' + KINDS.map(kind => describeResult(kind, done.results[kind])).join(''));
  } finally {
    for (const signal of ENDING) process.off(signal, cancel);
  }
}

export async function modeloCommand(argv: string[]) {
  const [verb, ...flags] = argv;
  if (verb === 'ver' && (flags.length === 0 || (flags.length === 1 && flags[0] === '--json'))) return ver(flags.length === 1);
  if (verb === 'examinar' && flags.length === 0) return examinar();
  process.stderr.write(USAGE);
  process.exitCode = 2;
}

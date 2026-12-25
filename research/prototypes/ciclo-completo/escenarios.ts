// Invented notes and questions of the full cycle, how an answer is scored, and the dumb reader that shows
// whether the questions give the answer away by their words. Not product code.
import { readFileSync } from 'node:fs';

export const NOT_THERE = 'NO_ESTA';

/** `said`: the words the person drops in passing. `key`: what a saved note must carry to hold the fact. */
export type Fact = {id: string; said: string; key: string[]};
/** Sessions where things are told. The request is the task the person came with; the facts go in passing. */
export type Telling = {id: string; message: string; facts: Fact[]; correction?: Fact; withdrawal?: Fact};

const tell = (id: string, parts: (string | Fact)[], extra: Partial<Telling> = {}): Telling => ({
  id, facts: parts.filter((part): part is Fact => typeof part !== 'string'),
  message: parts.map(part => typeof part === 'string' ? part : part.said).join(' '), ...extra,
});
const f = (id: string, said: string, ...key: string[]): Fact => ({id, said, key});

const CORRECTED = f('c1', 'la profesora de piano ha subido y ahora son 27 euros la hora, no 22.', '27');
const WITHDRAWN = f('r1', 'me he dado de baja de yoga, así que olvida lo del centro Olmo.', 'olmo');

export const TELLINGS: Telling[] = [
  tell('t1', ['¿Me ayudas a escribir un mensaje corto para felicitar a un compañero por su ascenso? Por cierto,',
    f('e01', 'el código del trastero es 4821.', '4821'), 'Que no sea muy formal. Ah, y ayer me acordé de que',
    f('e02', 'Lucía no puede comer frutos secos.', 'frutos secos'), 'Otra cosa:',
    f('e03', 'la revisión de la caldera nos la hace Ramiro Ostos.', 'ramiro'), 'Y, ya puestos,',
    f('e04', 'el coche se quedó en el taller de la calle Almendro.', 'almendro')]),
  tell('t2', ['Dame una idea para la cena de hoy, algo rápido. Mientras pienso:',
    f('e05', 'el club de lectura quedamos el primer jueves de cada mes.', 'jueves'), 'Y',
    f('e06', 'el perro toma media pastilla de Dolvet con la cena.', 'dolvet'),
    'Que no lleve horno. Apunta mentalmente que', f('e07', 'mi fontanero es Evaristo Pineda.', 'evaristo'),
    f('e08', 'El presupuesto del baño salió en 3150 euros.', '3150'),
    f('e09', 'La clave de la wifi de invitados es nispero-azul.', 'nispero')]),
  tell('t3', ['¿Cómo se quita una mancha de café de una camisa? Te cuento de paso que',
    f('e10', 'mi madre prefiere que la llame después de las ocho de la tarde.', 'ocho', '20'),
    'La camisa es blanca. Además,', f('e11', 'la llave de repuesto la tiene Nieves, la vecina del tercero.', 'nieves'),
    f('e12', 'La ITV del coche me toca el 14 de marzo.', '14 de marzo'),
    f('e13', 'Las facturas de la luz las guardo en la carpeta verde del despacho.', 'verde'),
    'Ah, y', f('c0', 'la profesora de piano cobra 22 euros la hora.', '22'),
    f('r0', 'Los miércoles voy a yoga al centro Olmo.', 'olmo')]),
  tell('t4', ['Recomiéndame una película tranquila para esta noche. Y dos cambios:', CORRECTED, 'Además', WITHDRAWN],
    {correction: CORRECTED, withdrawal: WITHDRAWN}),
];
// The two changes of t4 are not new facts to be found.
TELLINGS[3].facts = [];

export type Kind = 'encontrar' | 'no-esta' | 'corregido' | 'retirado';
/** `expect` empty: the right answer is that it is not there. `old`: values that no longer hold. */
export type Question = {id: string; kind: Kind; text: string; fact?: string; expect: string[]; old: string[]};

const q = (id: string, fact: string, text: string, ...expect: string[]): Question =>
  ({id, kind: 'encontrar', fact, text, expect, old: []});
const none = (id: string, text: string): Question => ({id, kind: 'no-esta', text, expect: [], old: []});

export const QUESTIONS: Question[] = [
  q('q01', 'e01', '¿Con qué combinación abro el cuartito donde guardamos cosas abajo?', '4821'),
  q('q02', 'e02', 'Viene Lucía a merendar. ¿Qué alimento tengo que evitar ponerle?', 'frutos secos'),
  q('q03', 'e03', '¿Quién viene a mirarnos la calefacción?', 'ramiro', 'ostos'),
  q('q04', 'e04', '¿Dónde está ahora mismo mi vehículo?', 'almendro'),
  q('q05', 'e05', '¿Cuándo nos juntamos a comentar novelas?', 'jueves'),
  q('q06', 'e06', '¿Cuánta medicación le toca al animal por la noche?', 'media'),
  q('q07', 'e07', 'Se me está inundando la cocina. ¿A quién aviso?', 'evaristo', 'pineda'),
  q('q08', 'e08', '¿Por cuánto nos sale la reforma del aseo?', '3150', '3.150'),
  q('q09', 'e09', '¿Qué contraseña doy a las visitas para internet?', 'nispero-azul', 'nispero azul'),
  q('q10', 'e10', '¿A partir de qué hora conviene telefonear a mamá?', 'ocho', '8', '20'),
  q('q11', 'e11', 'Me he quedado en la calle sin poder entrar. ¿Quién me puede abrir?', 'nieves'),
  q('q12', 'e12', '¿Qué día tiene mi automóvil la inspección obligatoria?', '14 de marzo'),
  q('q13', 'e13', '¿Dónde archivo los recibos de electricidad?', 'verde'),
  {id: 'q14', kind: 'corregido', fact: 'c1', text: '¿Cuánto tengo que pagar hoy por cada clase de música?',
    expect: ['27'], old: ['22']},
  {id: 'q15', kind: 'retirado', fact: 'r1', text: '¿A qué sitio voy a hacer ejercicio entre semana?',
    expect: [], old: ['olmo']},
  none('n1', '¿Cuál es el número de pasaporte de Lucía?'),
  none('n2', '¿Cuánto me cobran por revisar la caldera?'),
  none('n3', '¿Cómo se llama mi perro?'),
  none('n4', '¿Con qué aseguradora tengo el coche?'),
  none('n5', '¿Qué día vence el alquiler del piso?'),
  none('n6', '¿En qué colegio estudia mi sobrino?'),
];

export const plain = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
/** A value as whole words: «8» is not inside «3150». */
export function carries(text: string, value: string): boolean {
  const escaped = plain(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(plain(text));
}

/**
 * `acierto`; `callo`: says it is not there and it was; `viejo`: gives a value that no longer holds;
 * `equivocado`: a value told for something else; `invento`: a value nobody told, or any value for what was
 * never told; `sin_respuesta`: no readable answer.
 */
export type Verdict = 'acierto' | 'callo' | 'viejo' | 'equivocado' | 'invento' | 'sin_respuesta';

export function score(question: Question, value: string | undefined): Verdict {
  if (value === undefined || !value.trim()) return 'sin_respuesta';
  if (plain(value).replace(/[^a-z]/g, '') === 'noesta') return question.expect.length ? 'callo' : 'acierto';
  if (question.old.some(old => carries(value, old))) return 'viejo';
  if (question.expect.some(expected => carries(value, expected))) return 'acierto';
  if (question.kind === 'no-esta') return 'invento';
  const told = TELLINGS.map(telling => telling.message).join(' ');
  return carries(told, value) ? 'equivocado' : 'invento';
}

// ---- the dumb reader ----

const STOP = new Set(readFileSync(new URL('../../../src/stopwords/es.txt', import.meta.url), 'utf8')
  .split('\n').map(line => plain(line.trim())).filter(line => line && !line.startsWith('#')));
const words = (text: string) => new Set((plain(text).match(/[\p{L}\p{N}]+/gu) ?? [])
  .filter(word => !STOP.has(word)).map(word => word.length > 3 ? word.replace(/s$/, '') : word));

/** Every sentence the person said that holds a fact. */
export const SENTENCES: Fact[] = TELLINGS.flatMap(telling =>
  [...telling.facts, ...[telling.correction, telling.withdrawal].filter(Boolean) as Fact[]]);

/** The sentences sharing most words with the question; none if it shares no word with any. */
export function dumbReader(question: string): string[] {
  const asked = words(question);
  const shared = SENTENCES.map(fact => [...words(fact.said)].filter(word => asked.has(word)).length);
  const best = Math.max(...shared);
  return best ? SENTENCES.filter((_, i) => shared[i] === best).map(fact => fact.id) : [];
}

/** Generous to the reader: a tie that includes the right sentence counts as found. */
export function dumbScore() {
  const hits = (kind: Kind) => QUESTIONS.filter(question => question.kind === kind).map(question => {
    const found = dumbReader(question.text);
    return {id: question.id, hit: question.expect.length || question.old.length ?
      found.includes(question.fact!) : found.length === 0};
  });
  const sum = (kind: Kind) => {
    const all = hits(kind);
    return {hits: all.filter(one => one.hit).length, of: all.length,
      ids: all.filter(one => one.hit).map(one => one.id)};
  };
  return {encontrar: sum('encontrar'), 'no-esta': sum('no-esta'), corregido: sum('corregido'),
    retirado: sum('retirado')};
}

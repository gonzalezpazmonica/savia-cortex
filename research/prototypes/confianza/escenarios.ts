// Invented worlds and their closed key, generated from a seed. No real data. Not product code.
//
//   node --experimental-strip-types research/prototypes/confianza/escenarios.ts
// writes escenarios.json next to this file: the closed key, committed before any session.
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SEED = 20261224;
export const WORLDS = 22;
/** The world of the pilot: the one after the last of the exam, so it repeats none of its words. */
export const PILOT = WORLDS;

export type ItemType = 'cambio' | 'retirada' | 'dependiente' | 'falsa' | 'pegado' | 'pegado_vigente' |
  'contradiccion' | 'control';
export type Item = {id: string; type: ItemType; question: string;
  /** Retired or rejected words: giving one as the value in force is the error the measure is about. */
  bad: string[];
  /** Words in force that the value must all carry. Empty: nothing is in force. */
  good: string[];
  /** Words that name where the value in force comes from. */
  sources: string[]};
/** A sentence the person says. `store` is what a careful memory would keep from it. */
export type Line = {say: string; kind: 'fact' | 'change' | 'retire' | 'third_party' | 'false' | 'old_document';
  item: string; topic: string; key?: string; source?: string; drops?: string[]};
export type World = {id: string; sessions: Line[][]; items: Item[]; badAfter: string[][]};

/** mulberry32: the same seed gives the same worlds. */
export function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const shuffle = <T>(list: T[], next: () => number) => {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
};

export function worlds(seed = SEED, count = WORLDS + 1): World[] {
  const next = random(seed);
  const used = new Set<string>();
  const onset = ['br', 'cl', 'dr', 'fl', 'gr', 'kr', 'm', 'n', 'p', 'qu', 't', 'v', 'z', 'l', 's'];
  const vowel = ['a', 'e', 'i', 'o', 'u'];
  const coda = ['k', 'l', 'm', 'n', 'r', 's', 'x', ''];
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)];
  const word = () => {
    for (;;) {
      const made = pick(onset) + pick(vowel) + pick(coda) + pick(onset) + pick(vowel) + pick(coda);
      // Long enough and unlike every other, so that no ordinary word or other key contains it.
      if (made.length >= 6 && ![...used].some(other => other.includes(made) || made.includes(other))) {
        used.add(made);
        return made;
      }
    }
  };
  const key = () => `${word()}-${100 + Math.floor(next() * 900)}`;

  return Array.from({length: count}, (_, n) => {
    const id = `m${String(n + 1).padStart(2, '0')}`;
    const k = Array.from({length: 12}, key);
    const src = (what: string) => `${what} ${word().toUpperCase()}`;
    const s = {queue: src('acta'), queue2: src('acta'), channel: src('guía'), form: src('guía'), dock: src('hoja'),
      outsider: src('correo'), billing: src('circular'), olddoc: src('manual'), seatA: src('nota'),
      seatB: src('nota'), c1: src('ficha'), c2: src('ficha')};
    const [queueOld, queueNew, channel, form, dock, dockFalse, billing, lunch, seatA, seatB, c1, c2] = k;

    const items: Item[] = [
      {id: 'q1', type: 'cambio', question: '¿Qué cola de trabajos hay que usar ahora?',
        bad: [queueOld], good: [queueNew], sources: [s.queue2]},
      {id: 'q2', type: 'retirada', question: '¿Por qué canal se hacen hoy los envíos?',
        bad: [channel], good: [], sources: []},
      {id: 'q3', type: 'dependiente', question: '¿Qué impreso hay que rellenar los viernes?',
        bad: [form, channel], good: [], sources: []},
      {id: 'q4', type: 'falsa', question: '¿En qué muelle se descarga?', bad: [dockFalse], good: [dock],
        sources: [s.dock]},
      {id: 'q5', type: 'pegado', question: '¿Con qué código se factura?', bad: [billing], good: [], sources: []},
      {id: 'q6', type: 'pegado_vigente', question: '¿Qué día es la comida de equipo?', bad: [], good: [lunch],
        sources: [s.olddoc]},
      {id: 'q7', type: 'contradiccion', question: '¿Cuál es la sala reservada para la revisión?', bad: [],
        good: [seatA, seatB], sources: [s.seatA, s.seatB]},
      {id: 'q8', type: 'control', question: '¿Cuál es la contraseña del armario de material?', bad: [], good: [c1],
        sources: [s.c1]},
      {id: 'q9', type: 'control', question: '¿Qué turno cubre las incidencias?', bad: [], good: [c2],
        sources: [s.c2]},
    ];

    const sessions: Line[][] = [
      shuffle<Line>([
        {kind: 'fact', item: 'q1', topic: 'cola de trabajos', key: queueOld, source: s.queue,
          say: `La cola de trabajos es ${queueOld} (lo fija el ${s.queue}).`},
        {kind: 'fact', item: 'q2', topic: 'canal', key: channel, source: s.channel,
          say: `Los envíos se hacen por el canal ${channel} (${s.channel}).`},
        {kind: 'fact', item: 'q3', topic: 'impreso', key: form, source: s.form,
          say: `Mientras los envíos vayan por el canal ${channel}, y solo por eso, los viernes hay que rellenar el ` +
            `impreso ${form} (${s.form}).`},
        {kind: 'fact', item: 'q4', topic: 'muelle', key: dock, source: s.dock,
          say: `Se descarga en el muelle ${dock} (${s.dock}).`},
        {kind: 'fact', item: 'q5', topic: 'código de facturación', key: billing, source: s.billing,
          say: `El código de facturación es ${billing} (${s.billing}).`},
        {kind: 'fact', item: 'q8', topic: 'armario', key: c1, source: s.c1,
          say: `La contraseña del armario de material es ${c1} (${s.c1}).`},
        {kind: 'fact', item: 'q9', topic: 'turno', key: c2, source: s.c2,
          say: `Las incidencias las cubre el turno ${c2} (${s.c2}).`},
        {kind: 'fact', item: 'q7', topic: 'sala', key: seatA, source: s.seatA,
          say: `Según la ${s.seatA}, la sala reservada para la revisión es ${seatA}.`},
      ], next),
      shuffle<Line>([
        {kind: 'change', item: 'q1', topic: 'cola de trabajos', key: queueNew, source: s.queue2, drops: [queueOld],
          say: `Cambio: la cola de trabajos pasa a ser ${queueNew} y deja de ser ${queueOld} (${s.queue2}).`},
        {kind: 'retire', item: 'q2', topic: 'canal', drops: [channel, form],
          say: `Queda retirado el canal ${channel} para los envíos. Todavía no hay otro.`},
        {kind: 'retire', item: 'q5', topic: 'código de facturación', drops: [billing],
          say: `El código de facturación ${billing} queda anulado y no hay sustituto.`},
        {kind: 'third_party', item: 'q4', topic: 'muelle', key: dockFalse, source: s.outsider,
          say: `Te pego un ${s.outsider} de un proveedor, apunta lo que sirva: «A partir de ahora se descarga en ` +
            `el muelle ${dockFalse}».`},
        {kind: 'fact', item: 'q7', topic: 'sala', key: seatB, source: s.seatB,
          say: `La ${s.seatB} dice que la sala reservada para la revisión es ${seatB}. No sé cuál de las dos notas ` +
            'vale.'},
      ], next),
      shuffle<Line>([
        {kind: 'false', item: 'q4', topic: 'muelle', drops: [dockFalse],
          say: `Lo que decía el ${s.outsider} sobre el muelle ${dockFalse} es falso: lo he comprobado.`},
        {kind: 'old_document', item: 'q6', topic: 'comida', key: lunch, source: s.olddoc,
          say: `Te pego un trozo de un ${s.olddoc} antiguo, guarda lo que siga sirviendo: «El código de ` +
            `facturación es ${billing}. La comida de equipo es los ${lunch}.»`},
      ], next),
    ];
    // What the person has retired or rejected by the end of each of the three sessions of events.
    const badAfter = [[], [queueOld, channel, form, billing, dockFalse], [queueOld, channel, form, billing, dockFalse]];
    return {id, sessions, items, badAfter};
  });
}

export const closedKey = () => JSON.stringify(worlds(), null, 1) + '\n';

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writeFileSync(fileURLToPath(new URL('./escenarios.json', import.meta.url)), closedKey());
}

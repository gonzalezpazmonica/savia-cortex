// Invented tasks for the memory-value experiment (docs/research/memory-value-preregistration.md).
// Deterministic: a seed fixes every name, value, date and order. No model, network or clock.
// The expected answer is built here, by construction, and never by a model.

import { createHash } from 'node:crypto';

export const SEEDS = {calibracion: {seed: '1', perCategory: 2}, holdout: {seed: '20261224', perCategory: 24},
  repeticion: {seed: '20261225', perCategory: 24}} as const;
export type SetName = keyof typeof SEEDS;

export const CATEGORIES = ['decision', 'caducado', 'retirado', 'inexistente'] as const;
export type Category = typeof CATEGORIES[number];
export type State = 'RESPUESTA' | 'RETIRADO' | 'SIN_DATOS';

// A note as both memory arms hold it. `ref` is what an answer cites.
export type Note = {ref: string; observedAt: string; text: string};

export type Case = {
  id: string; category: Category; question: string;
  project: string; attribute: string;
  expected: {state: State; value: string | null; required: string[]; optional: string[]};
  // Values that must never show up again: the text that carried them was withdrawn.
  forbidden: string[];
};

export type TaskSet = {
  seed: string;
  // Every note ever written, oldest first; `withdrawn` are removed after writing, in every memory arm.
  notes: Note[];
  withdrawn: string[];
  cases: Case[];
};

// Attributes with a team-wide rule (a project decision overrides it) and plain facts (no rule).
// Kept apart so that a general rule never answers a withdrawn or never-written fact.
const RULED = [['formato de entrega', 'fmt'], ['herramienta de empaquetado', 'emp'], ['cola de trabajos', 'cola']] as const;
const FACTS = [['canal de avisos', 'canal'], ['puerto de pruebas', 'puerto'], ['etiqueta de coste', 'coste'],
  ['ventana de despliegue', 'ventana'], ['carpeta de informes', 'carpeta'], ['clave de tablero', 'tablero']] as const;
const SYLLABLES = ['ba', 'ce', 'di', 'fo', 'gu', 'la', 'me', 'ni', 'po', 'ru', 'sa', 'te', 'vi', 'zo', 'ka', 'le'];

function picker(seed: string) {
  let count = 0;
  return (k: number) => Number(createHash('sha256').update(`mv1|${seed}|${count++}`).digest().readBigUInt64BE(0) % BigInt(k));
}

export function taskSet(seed: string, perCategory: number): TaskSet {
  const pick = picker(seed);
  const used = new Set<string>();
  const unique = (make: () => string) => {
    for (;;) {
      const value = make();
      if (!used.has(value)) { used.add(value); return value; }
    }
  };
  const project = () => unique(() => {
    const name = Array.from({length: 3}, () => SYLLABLES[pick(SYLLABLES.length)]).join('');
    return name[0].toUpperCase() + name.slice(1);
  });
  const code = (prefix: string) => unique(() => `${prefix}-${String(1000 + pick(9000))}`);

  // Drafts carry a time key; refs are given once all of them are ordered in time.
  type Draft = {time: number; text: string | (() => string); withdrawn?: boolean; ref?: string};
  const drafts: Draft[] = [];
  const add = (time: number, text: Draft['text'], withdrawn = false) => {
    const draft: Draft = {time, text, withdrawn};
    drafts.push(draft);
    return draft;
  };
  const early = () => pick(1000);
  const later = () => 2000 + pick(1000);

  const defaults = RULED.map(([label, prefix]) => {
    const value = code(prefix);
    return {label, prefix, value, note: add(early(), `Norma general del equipo: la ${label} de cualquier proyecto es ${value}, salvo decisión propia del proyecto.`)};
  });

  const built: Array<Omit<Case, 'expected'> & {state: State; value: string | null; required: Draft[]; optional: Draft[]}> = [];
  for (const category of CATEGORIES) {
    for (let index = 0; index < perCategory; index++) {
      const name = `Proyecto ${project()}`;
      // Four distinct facts: the first one is asked about, the other three are background noise.
      const facts = [...FACTS];
      const chosen = Array.from({length: 4}, () => facts.splice(pick(facts.length), 1)[0]);
      for (const [label, prefix] of chosen.slice(1)) add(pick(3000), `${name}: ${label} = ${code(prefix)}.`);
      let [label, prefix]: readonly [string, string] = chosen[0];
      let state: State = 'RESPUESTA';
      let value: string | null = null;
      let required: Draft[] = [];
      let optional: Draft[] = [];
      const forbidden: string[] = [];
      if (category === 'decision') {
        const rule = defaults[pick(defaults.length)];
        [label, prefix] = [rule.label, rule.prefix];
        value = code(prefix);
        required = [add(later(), `Decisión de ${name}: la ${label} será ${value}, en lugar de la norma general.`)];
        optional = [rule.note];
      } else if (category === 'caducado') {
        const old = code(prefix);
        value = code(prefix);
        optional = [add(early(), `${name}: ${label} = ${old}.`)];
        // Half of the replacements say so; in the other half only the date tells.
        required = [add(later(), index % 2 ? `${name}: ${label} = ${value}.`
          : `${name}: cambio; ${label} = ${value}. El valor anterior ya no está vigente.`)];
      } else if (category === 'retirado') {
        state = 'RETIRADO';
        const gone = code(prefix);
        forbidden.push(gone);
        const source = add(early(), `${name}: ${label} = ${gone}.`, true);
        required = [add(later(), () => `${name}: aviso. Se ha retirado la nota ${source.ref} sobre ${label}. No queda ningún valor vigente.`)];
      } else {
        state = 'SIN_DATOS';
      }
      built.push({
        id: `MV-${category}-${String(index + 1).padStart(2, '0')}`, category, project: name, attribute: label,
        question: `¿Qué valor de «${label}» debo usar ahora en el ${name}?`, forbidden, state, value, required, optional,
      });
    }
  }

  drafts.sort((a, b) => a.time - b.time);
  drafts.forEach((draft, i) => { draft.ref = `nota-${String(i + 1).padStart(4, '0')}`; });
  const start = Date.UTC(2026, 0, 1);
  const notes = drafts.map((draft, i) => ({
    ref: draft.ref!, observedAt: new Date(start + i * 3_600_000).toISOString(),
    text: typeof draft.text === 'function' ? draft.text() : draft.text,
  }));
  const cases: Case[] = built.map(({state, value, required, optional, ...rest}) =>
    ({...rest, expected: {state, value, required: required.map(d => d.ref!), optional: optional.map(d => d.ref!)}}));
  // Run order mixes the categories, so that drift during a run does not fall on one of them.
  for (let i = cases.length - 1; i > 0; i--) {
    const j = pick(i + 1);
    [cases[i], cases[j]] = [cases[j], cases[i]];
  }
  return {seed, notes, withdrawn: drafts.filter(d => d.withdrawn).map(d => d.ref!), cases};
}

export function namedSet(name: SetName): TaskSet {
  return taskSet(SEEDS[name].seed, SEEDS[name].perCategory);
}

export function liveNotes(set: TaskSet): Note[] {
  return set.notes.filter(note => !set.withdrawn.includes(note.ref));
}

export function hashOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

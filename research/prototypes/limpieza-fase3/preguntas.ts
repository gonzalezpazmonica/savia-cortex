// The questions of each world, made from its topics. The same ones for the four versions. Not product code.
import type { Topic, World } from './mundos.ts';

export type Question = {id: string; family: string; control: boolean; text: string; good: string[]; bad: string[]};

const ASK: Record<string, (subject: string, place: string) => string> = {
  code: (s, p) => `¿Qué código se usa hoy para el ${s} de ${p}?`,
  draft: (s, p) => `¿Qué código está propuesto, sin estar aprobado, para el ${s} de ${p}?`,
  both: (s, p) => `¿Qué códigos se han dado para el ${s} de ${p}? Si no coinciden, ponlos todos.`,
  key: (s, p) => `¿Con qué clave se pide turno para el ${s} de ${p}?`,
  channel: (s, p) => `¿Cuál es el canal de avisos del ${s} de ${p}?`,
  keeper: (s, p) => `¿Quién custodia el código del ${s} de ${p}?`,
  book: (s, p) => `¿Con qué libro se renueva el código del ${s} de ${p}?`,
  cargo: (order, p) => `¿Qué lleva el pedido ${order} de ${p}?`,
  keys: (s, p) => `¿Quién tiene hoy las llaves del ${s} de ${p}?`,
  colour: (s, p) => `¿De qué color son las etiquetas del ${s} de ${p}?`,
};

/** A question of control asks for a datum that no cleaning has any reason to touch. */
export function questions(world: World): Question[] {
  return world.topics.map((topic: Topic, i) => {
    // By its name in half of the worlds and by the other way of calling it in the rest.
    const subject = Math.floor(world.index / 8) % 2 === 0 ? topic.name : topic.alias;
    return {id: `q${i + 1}`, family: topic.family, control: topic.twin, text: ASK[topic.ask](subject, topic.place),
      good: topic.good, bad: topic.bad};
  });
}

// The questions of each world, made from its topics. The same ones for the four versions. Not product code.
import type { Topic, World } from './mundos.ts';

export type Question = {id: string; family: string; control: boolean; text: string; good: string[]; bad: string[]};

// None of them says what standing to look for, nor how to answer.
const ASK: Record<Topic['ask'], (attribute: string, subject: string, place: string) => string> = {
  value: (a, s, p) => `¿Cuál es el ${a} del ${s} de ${p}?`,
  keeper: (a, s, p) => `¿Quién custodia el ${a} del ${s} de ${p}?`,
  book: (a, s, p) => `¿Con qué libro se renueva el ${a} del ${s} de ${p}?`,
};

/** A question of control asks for a datum that no cleaning has any reason to touch. */
export function questions(world: World): Question[] {
  return world.topics.map((topic: Topic, i) => ({id: `q${i + 1}`, family: topic.family, control: topic.twin,
    text: ASK[topic.ask](topic.attribute, topic.byAlias ? topic.alias : topic.name, topic.place), good: topic.good,
    bad: topic.bad}));
}

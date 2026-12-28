// What a person would ask about a subject. It sees the subject only, never the text of a note.

export type Subject = {form: 'día'; topic: string; place: string} | {form: 'hora'; unit: number; place: string};

export function questions(subject: Subject): {find: string; search: string} {
  if (subject.form === 'día') {
    const topic = subject.topic.toLowerCase();
    return {find: `¿Qué día es ${topic} en ${subject.place}?`, search: `${topic} en ${subject.place}`};
  }
  return {find: `¿A qué hora cierra la nave ${subject.unit} de ${subject.place}?`,
    search: `nave ${subject.unit} de ${subject.place}`};
}

// Filler common to both partitions: 1200 invented sections in 150 documents, only everyday words,
// so that generic words are as unhelpful as in a real set of notes. Fixed seed.
const WORDS = ('equipo reunión plazo revisar semana persona actividad asociación local avisar hoja apuntar mes propuesta ' +
  'lista material llamar pendiente calendario acuerdo barrio temporada año día cambio nombre grupo mañana tarde ' +
  'pedir preparar confirmar enviar recoger organizar decidir comentar antes después cada todos nuevo anterior ' +
  'sala fiesta puerta armario cuaderno pizarra carpeta agenda normas política solicitud evento público invitados ' +
  'the team week review note meeting month policy next').split(' ');

export function noise(sections = 1200, documents = 150): Array<{ref: string; text: string}> {
  let state = 20261224;
  const pick = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 8) % n;
  };
  const words = (count: number) => Array.from({length: count}, () => WORDS[pick(WORDS.length)]).join(' ');
  return Array.from({length: sections}, (_, i) => ({
    ref: `apuntes-${i % documents}.md`,
    text: `${words(2 + pick(3))}\n${words(12 + pick(40))}.`,
  }));
}

// 300 invented Markdown notes and 20 questions about them, shared by the measures of
// docs/measurements/2026-12-28-tanda-m.md. Deterministic: no clock, no randomness, nothing personal.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The answers. Each question is worded as a person would ask it, not as the note says it.
export const TARGETS: Array<{file: string; title: string; body: string; question: string}> = [
  ['casa/caldera.md', 'Caldera', 'La revisión anual de la caldera toca en marzo. La hace Gas Tormes y cuesta 85 euros.', '¿Cuándo toca revisar la caldera?'],
  ['casa/contador-agua.md', 'Contador del agua', 'El contador del agua está en el armario del portal, a la izquierda de los buzones.', '¿Dónde está el contador del agua?'],
  ['casa/trastero.md', 'Trastero', 'La llave del trastero cuelga detrás de la puerta de la cocina, en el llavero rojo.', '¿Dónde guardo la llave del trastero?'],
  ['casa/persiana.md', 'Persiana del salón', 'La persiana del salón se atasca. La arregló Cipriano cambiando la cinta.', '¿Quién arregló la persiana?'],
  ['coche/itv.md', 'ITV del coche', 'La inspección del coche caduca el 14 de septiembre. Pedir cita en la estación de Villares.', '¿Cuándo caduca la ITV?'],
  ['coche/ruedas.md', 'Neumáticos', 'Las ruedas delanteras se cambiaron con 62000 kilómetros. Medida 205/55 R16.', '¿Qué medida de neumáticos lleva el coche?'],
  ['coche/seguro.md', 'Seguro del coche', 'La póliza del coche vence en mayo; la grúa está incluida desde el kilómetro cero.', '¿El seguro incluye grúa?'],
  ['salud/dentista.md', 'Dentista', 'La limpieza dental es cada ocho meses con la doctora Arranz, los martes por la tarde.', '¿Cada cuánto me toca la limpieza de dientes?'],
  ['salud/alergia.md', 'Alergia del gato', 'El gato no tolera el pienso con pollo: le salen ronchas. Comprar el de salmón.', '¿Qué comida le sienta mal al gato?'],
  ['salud/vacuna.md', 'Vacuna del tétanos', 'La última dosis del tétanos fue en 2021; el recuerdo toca diez años después.', '¿Cuándo me puse la vacuna del tétanos?'],
  ['huerto/limonero.md', 'Limonero', 'El limonero se riega lunes y viernes en verano. En invierno, una vez cada quince días.', '¿Cada cuánto riego el limonero?'],
  ['huerto/tomates.md', 'Tomates', 'Sembrar los tomates en semillero a mediados de febrero y pasarlos a tierra en mayo.', '¿En qué mes se plantan los tomates?'],
  ['papeles/renta.md', 'Declaración de la renta', 'Para la renta hacen falta el certificado de retenciones y el recibo del alquiler.', '¿Qué documentos necesito para Hacienda?'],
  ['papeles/pasaporte.md', 'Pasaporte', 'El pasaporte está en la carpeta azul del cajón del escritorio y vale hasta 2031.', '¿Dónde está el pasaporte?'],
  ['papeles/garantia.md', 'Lavadora', 'La lavadora se compró en Electrodomésticos Duero con tres años de garantía.', '¿Qué garantía tiene la lavadora?'],
  ['viajes/maleta.md', 'Equipaje de mano', 'La maleta de cabina no puede pasar de 10 kilos ni de 55 centímetros de alto.', '¿Cuánto puede pesar la maleta de mano?'],
  ['viajes/pueblo.md', 'Casa del pueblo', 'En la casa del pueblo hay que cerrar la llave de paso al irse, o revienta la tubería con la helada.', '¿Qué hay que hacer antes de marcharse del pueblo?'],
  ['cocina/pan.md', 'Masa del pan', 'Para el pan: 500 gramos de harina, 340 de agua y 10 de sal; reposar doce horas en frío.', '¿Cuánta agua lleva el pan?'],
  ['cocina/lentejas.md', 'Lentejas', 'Las lentejas de la abuela llevan laurel y un chorro de vinagre al final.', '¿Cuál es el truco de las lentejas?'],
  ['colegio/tutoria.md', 'Tutoría', 'La tutora recibe a las familias los jueves de 16:00 a 17:00, con cita previa.', '¿Qué día atiende la profesora a los padres?'],
].map(([file, title, body, question]) => ({file: file!, title: title!, body: body!, question: question!}));

const TOPICS = ['caldera', 'contador', 'trastero', 'persiana', 'coche', 'neumático', 'seguro', 'dentista', 'gato', 'vacuna',
  'limonero', 'tomate', 'renta', 'pasaporte', 'lavadora', 'maleta', 'pueblo', 'pan', 'lentejas', 'colegio'];
const DOINGS = ['Apunte de la visita', 'Presupuesto pedido', 'Duda pendiente', 'Recibo guardado', 'Llamada hecha',
  'Cambio previsto', 'Aviso del vecino', 'Lista de compra', 'Idea para el año que viene', 'Nota de la reunión',
  'Incidencia resuelta', 'Precio comparado', 'Cita anulada', 'Recordatorio'];
const SENTENCES = [
  'Se habló por teléfono y quedaron en confirmar la fecha la semana siguiente.',
  'El importe quedó anotado en la libreta verde, pendiente de revisar con calma.',
  'No urge: puede esperar a que pase la temporada y haya menos gente.',
  'Comparar con lo que costó el año anterior antes de decidir nada.',
  'Quedó una copia del recibo en la carpeta de la estantería del pasillo.',
  'Preguntar a Remedios si conoce a alguien de confianza para hacerlo.',
  'La próxima vez conviene llamar por la mañana, que atienden antes.',
  'Falta por saber si el precio incluye el desplazamiento y las piezas.',
];

export type Files = Map<string, string>;

export const note = (title: string, body: string) => `# ${title}\n\n${body}\n`;

export function corpus(): Files {
  const files: Files = new Map(TARGETS.map(target => [target.file, note(target.title, target.body)]));
  // Ten long notes, each cut at its headings.
  for (let i = 0; i < 10; i++) {
    const topic = TOPICS[i * 2]!;
    const sections = ['Antes', 'Durante', 'Después'].map((name, s) => `## ${name}\n\n` +
      Array.from({length: 24}, (_, k) => `${SENTENCES[(i + s + k) % SENTENCES.length]} Entrada ${i}-${s}-${k}.`).join(' '));
    files.set(`diario/${topic}-${i}.md`, `# Cuaderno de ${topic} ${i}\n\n${sections.join('\n\n')}\n`);
  }
  // The rest share the vocabulary of the answers, so that the questions have something to be confused with.
  for (let i = 0; files.size < 300; i++) {
    const topic = TOPICS[i % TOPICS.length]!, doing = DOINGS[i % DOINGS.length]!;
    const body = Array.from({length: 2 + (i % 7)}, (_, k) => SENTENCES[(i * 3 + k) % SENTENCES.length]).join(' ');
    files.set(`varios/${String(i).padStart(3, '0')}.md`,
      note(`${doing}: ${topic} (${i})`, `Sobre ${topic}, apunte número ${i}. ${body}`));
  }
  return files;
}

const MTIME = new Date('2026-12-01T12:00:00Z');

export function write(folder: string, file: string, content: string): void {
  const path = join(folder, file);
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, content);
  utimesSync(path, MTIME, MTIME);
}

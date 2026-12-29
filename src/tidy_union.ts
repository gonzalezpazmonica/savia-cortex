// SC-024: joining two notes with their own sentences. Here a text is cut into numbered sentences, and a list of numbers is
// turned into the text of a union, copied whole from the notes. Nothing here writes a word, reads the memory or reaches a
// model. docs/contracts/tidy-v0.md describes it.
import { normalise } from './marks.ts';
import type { TidyNote } from './store.ts';

// A sentence of a note: which one, counting from 1.
export type Pick = {record_id: string; sentence: number};
export type Copied = Pick & {text: string};
// What joining comes to. `lost`: the sentences that stay out, which go on in the history of their note.
export type Joined = {text: string; source_ref: string; observed_at: string; sentences: Copied[]; lost: Copied[];
  // Whether the notes name one source. Whatever they name, the union is one note and one support.
  same_source: boolean; supports: 1};

// More than these, and a note is not cut: nobody would read the card.
export const MAX_SENTENCES = 40;
const MAX_TEXT_BYTES = 65_536;
const MAX_SOURCE_BYTES = 1024;

// ── Cutting ────────────────────────────────────────────────────────────────

const LINE_END = /[^\S\r\n]*(?:\r\n|\r|\n)\s*/g;
const STOP = /([.!?…]+)["'»”’)\]]*[^\S\r\n]+(?=\S)/g;
const ENDED = /[.!?…:;]["'»”’)\]]*$/u;
const ITEM = /^(?:[-*•–—·+]\s|\d{1,3}[.)]\s|\p{L}\)\s|#{1,6}\s)/u;
const STARTS = /^["'«“‘(\[]*[¿¡\p{Lu}\p{Lt}\p{N}]/u;
// After these a name or a number follows, so their full stop ends nothing.
const LEADS = new Set(['sr', 'sra', 'srta', 'sres', 'dr', 'dra', 'd', 'dña', 'dn', 'art', 'arts', 'pág', 'págs', 'pag', 'pags', 'núm', 'núms', 'num', 'av',
  'avda', 'ctra', 'tel', 'tfno', 'cap', 'vol', 'fig', 'ej', 'mr', 'mrs', 'ms', 'prof', 'ing', 'lic']);
// After these it may end a sentence or not. Only those with the shape of a whole word have to be here: `WORD` doubts of the rest.
const EITHER = new Set(['cía', 'cia', 'gral', 'excmo', 'excma', 'exmo', 'exma', 'ilmo', 'ilma', 'depto', 'admón', 'admon', 'admin', 'dir', 'col', 'cód', 'cod', 'mod',
  'res', 'urb', 'pol', 'del', 'fra', 'tít', 'tit', 'trad', 'adj', 'plta', 'pral', 'mín', 'nal', 'gen', 'cor', 'hno', 'hna', 'cdo',
  'etc', 'aprox', 'máx', 'max', 'min', 'seg', 'ud', 'uds', 'ca', 'ed', 'ee', 'uu', 'izq', 'dcha', 'esq', 'ene', 'feb', 'mar', 'abr', 'jun', 'jul',
  'ago', 'sep', 'sept', 'oct', 'nov', 'dic', 'inc', 'st', 'apto', 'apta', 'aptos', 'aptas', 'edo', 'unid',
  'urbaniz', 'parcel', 'escal', 'biblio', 'vicepres']);
// How a whole word of Spanish is built, without its accents: syllables that begin and join as those of Spanish do, and an ending that
// it has. This says what is sure and not what is doubtful, so that a shortened word that nobody foresaw («plza», «entlo», «izqda»)
// is doubted of. A word that it does not know only leaves a note without joining. Some groups («rr», «bl») can be read in two ways, so
// no word longer than `LONGEST` is looked at: each more would double the time.
const LONGEST = 30;
const ONSET = '(?:[bcdfgpt]r|[bcfgp]l|ch|ll|[b-df-hj-np-tv-zñ])';
const CODA = '(?:[nbrdl]?s|[lr]|n(?![bp])|m(?=[bpn])|b(?![bpf])|c(?=[ctn])|d(?=[vmjqyh])|f(?=t)|g(?=[nmd])|p(?=[tcsn])|t(?=[lmnb])|x(?=[ptchqf])|z(?=[cgmnq]))';
const WORD = new RegExp(`^(?:${ONSET}|ps)?[aeiou]+(?:(?:rr|${CODA}?${ONSET})[aeiou]+)*[dlnrsyz]?$`, 'u');
// With one group of vowels a shortened word is built like a whole one («ped», «vie»), so here the whole ones are said. Without accents.
const ONE_GROUP = /^[^aeiou]*[aeiou]+[^aeiou]*$/u;
const SHORT = new Set(('a al algo aun bar bien buen buey cal caos casi cien cinco con cruz cual cuan da dan dar das de den des di dia dias dice dio dios dos dual ' +
  'el en era es fe fiel fiar fin flor fue fui gas gel gran gris ha han has hay he hoy ir juan juez la las le leer leon les ley lio lios lo los luis luz mal mas me mes mi ' +
  'miel mil mio mia mios mias mis muy ni no nos nuez o oid oir oro os pais pan par paz pez pie pies piel plan por pues que quien raiz real red rey rio rios sal sed seis ' +
  'ser si sin sol son su sur sus tal tan te tia tias tio tios tos tras tren tres tu tus un va vais van vas ven ver vez vi via vias vio voz voy ya yo doy soy estoy ' +
  'cruel crear creer leal leido pio caer traer reir pion peon guion diez rol ruin vos frio brio brios trio crio crios cria crias criar guia guias guiar huir fluir lee leo lea ve veo ves vea feo fea ' +
  'boa pua flan clan').split(' '));
// Whole words that end as no other does.
const ODD = new Set(['reloj', 'club', 'robot', 'internet', 'album']);
// What is said alone as a whole sentence, short as it is.
const ALONE = new Set(['hola', 'adiós', 'sí', 'no', 'vale', 'bien', 'listo', 'lista', 'hecho', 'fin', 'nada']);
// Tables, code and characters that cut a line in some programs and not in others.
const NOT_PROSE = /```|~~~|^\s*\||[\u000b\u000c\u001c-\u001f\u0085\u2028\u2029]/mu;

// Without accents; «ñ» is a letter of its own.
const plain = (word: string) => word.replace(/[áéíóúü]/gu, c => 'aeiouu'['áéíóúü'.indexOf(c)]);

// Whether the full stop of `before`, which starts where its sentence does, ends it, given what follows it; undefined when it cannot be
// told. `same_line`: what follows goes on in the line, so that only the full stop says that the sentence ends.
function stops(before: string, next: string, same_line: boolean): boolean | undefined {
  // The number of an item of a list.
  if (/^\s*\d{1,3}$/u.test(before)) return false;
  const written = /[\p{L}\p{M}\p{N}.]*$/u.exec(before)![0].normalize('NFC');
  // Nothing written just before the stop. It is sure after what closes, a sign such as «%» or «€»; not after a mark of format.
  if (written === '') return /["'»”’)\]%‰\p{S}]$/u.test(before) && !/[`~]$/.test(before) ? true : undefined;
  const word = written.toLowerCase();
  if (LEADS.has(word)) return false;
  const letters = /^[\p{L}\p{M}.]+$/u.test(word);
  // «30kg»: what is stuck to a number is a unit or something else shortened.
  if (!letters && /\p{L}$/u.test(word)) return undefined;
  if (EITHER.has(word) || (word === 'no' && /^\p{N}/u.test(next))) return undefined;
  if (letters && !ODD.has(plain(word)) && (/^.$/u.test(word) || word.length > LONGEST || !WORD.test(plain(word)) || (ONE_GROUP.test(plain(word)) && !SHORT.has(plain(word))))) return undefined;
  // A number goes on after a shortened word of any shape: «ped. 33». In the same line no word is sure before it.
  if (same_line && letters && /^["'«“‘(\[]*\p{N}/u.test(next)) return undefined;
  // A short word that is all there is before the stop, or a short name: «Exp. 33», «la Fra. 33». It may be a shortened one.
  const alone = !/[\p{L}\p{N}]/u.test(before.normalize('NFC').slice(0, -written.length || undefined));
  if (same_line && letters && (alone ? word.length <= 5 && !ALONE.has(word) : word.length <= 4 && /^\p{Lu}/u.test(written))) return undefined;
  return true;
}

// Every quotation or parenthesis that opens in it closes in it.
function whole(piece: string): boolean {
  const text = piece.replace(/^\s*(?:\d{1,3}|\p{L})\)\s/u, '');
  // Between two letters it is an apostrophe.
  const quoted = text.replace(/(?<=\p{L})['’](?=\p{L})/gu, '');
  if (['"', "'", '`'].some(mark => (quoted.split(mark).length - 1) % 2 !== 0)) return false;
  return ['«»', '“”', '‘’', '‹›', '()', '[]'].every(([open, close]) => {
    let depth = 0;
    for (const c of quoted) {
      if (c === open) depth++;
      if (c === close && --depth < 0) return false;
    }
    return depth === 0;
  });
}

// The sentences of a text, each with the spaces that follow it: put together they are the text, byte for byte. `safe` is false
// when it cannot be told where one ends, or one alone would be a part of another; such a note is not joined.
export function split(text: string): {pieces: string[]; safe: boolean} {
  let safe = !NOT_PROSE.test(text);
  const cuts: number[] = [];
  for (const found of text.matchAll(LINE_END)) {
    const [from, to] = [found.index, found.index + found[0].length];
    if (text.slice(0, from).trim() === '' || to === text.length) continue;
    cuts.push(to);
    // A line that ends without a stop and goes on in the next one may be one sentence.
    const blank = (found[0].match(/\r\n|\r|\n/g) ?? []).length > 1;
    if (blank || ITEM.test(text.slice(to))) continue;
    const before = text.slice(cuts.at(-2) ?? 0, from).replace(/["'»”’)\]]*$/u, '');
    if (!ENDED.test(text.slice(0, from)) || (/[^.]\.$/.test(before) && stops(before.slice(0, -1), text.slice(to), false) !== true)) safe = false;
  }
  const lines = [0, ...cuts, text.length];
  for (let i = 0; i + 1 < lines.length; i++) {
    const line = text.slice(lines[i], lines[i + 1]).trimEnd();
    let start = 0;
    for (const found of line.matchAll(STOP)) {
      const to = found.index + found[0].length;
      const next = line.slice(to);
      if (!STARTS.test(next)) continue;
      const ends = /…|\.\./.test(found[1]) ? undefined : found[1] === '.' ? stops(line.slice(start, found.index), next, true) : true;
      if (ends === false) continue;
      if (ends === undefined) safe = false;
      cuts.push(lines[i] + to);
      start = to;
    }
  }
  const at = [0, ...cuts.sort((a, b) => a - b), text.length];
  const pieces = at.slice(1).map((to, i) => text.slice(at[i], to));
  return {pieces, safe: safe && pieces.length <= MAX_SENTENCES && pieces.every(whole)};
}

// The sentences as they are copied and shown: without the spaces around them. Undefined for a note that is not cut.
export function sentencesOf(text: string): string[] | undefined {
  const {pieces, safe} = split(text);
  return safe ? pieces.map(piece => piece.trim()) : undefined;
}

// ── Joining ────────────────────────────────────────────────────────────────

const words = (text: string) => ` ${normalise(text).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()} `;

// Whether two notes may be joined at all, by where and whom they come from: one person, project and kind, all of it known, and
// nothing that rests on either, which would be left without it.
export function joinable(a: TidyNote, b: TidyNote): boolean {
  return a.principal !== null && a.principal === b.principal && a.project !== null && a.project === b.project && a.kind === b.kind &&
    [a, b].every(note => note.entered_via !== 'unknown' && note.depend_on_it.length === 0 && note.conclusions.length === 0);
}

// The union that these numbers make, one sentence on each line. Undefined unless every number is there once, those of a note go in the
// order of the note, no sentence is said twice and each note brings something that the other does not say.
export function unionOf(notes: TidyNote[], picks: Pick[]): Joined | undefined {
  const cut = new Map(notes.map(note => [note.record_id, sentencesOf(note.text)]));
  if (notes.length !== 2 || cut.size !== 2 || !joinable(notes[0], notes[1])) return undefined;
  const last = new Map<string, number>();
  const sentences: Copied[] = [];
  for (const {record_id, sentence} of picks) {
    const text = cut.get(record_id)?.[sentence - 1];
    if (text === undefined || sentence <= (last.get(record_id) ?? 0)) return undefined;
    last.set(record_id, sentence);
    sentences.push({record_id, sentence, text});
  }
  if (new Set(sentences.map(({text}) => words(text))).size !== sentences.length) return undefined;
  const said = notes.map(note => words(note.text));
  const adds = notes.every(({record_id}, i) => cut.get(record_id) !== undefined && !said[1 - i].includes(said[i]) &&
    sentences.some(copied => copied.record_id === record_id && !said[1 - i].includes(words(copied.text))));
  const text = sentences.map(copied => copied.text).join('\n');
  const same_source = normalise(notes[0].source_ref) === normalise(notes[1].source_ref);
  const source_ref = same_source ? notes[0].source_ref : notes.map(note => note.source_ref).join(' + ');
  if (!adds || Buffer.byteLength(text, 'utf8') > MAX_TEXT_BYTES || Buffer.byteLength(source_ref, 'utf8') > MAX_SOURCE_BYTES) return undefined;
  const lost = notes.flatMap(({record_id}) => cut.get(record_id)!.map((text, i) => ({record_id, sentence: i + 1, text})))
    .filter(copied => !sentences.some(({record_id, sentence}) => record_id === copied.record_id && sentence === copied.sentence));
  return {text, source_ref, observed_at: notes.map(note => note.observed_at).sort().at(-1)!, sentences, lost, same_source, supports: 1};
}

// Whether the sentences that a copy gives of a union are those of its text and, for each note whose old text is there, of that note.
export function fits(text: string | undefined, sentences: Pick[], old: (id: string) => string | undefined): boolean {
  if (sentences.length === 0 || new Set(sentences.map(({record_id, sentence}) => JSON.stringify([record_id, sentence]))).size !== sentences.length) return false;
  const lines = text === undefined ? undefined : split(text).pieces.map(piece => piece.trim());
  if (lines !== undefined && lines.length !== sentences.length) return false;
  return sentences.every(({record_id, sentence}, i) => {
    const source = old(record_id);
    const copied = source === undefined ? undefined : sentencesOf(source)?.[sentence - 1];
    return source === undefined || (copied !== undefined && (lines === undefined || lines[i] === copied));
  });
}

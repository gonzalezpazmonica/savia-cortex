// The review by batches (research/prototypes/revisar-lotes): what is prepared for a session with a person and how it is scored.
// Every session here is simulated, against the real form, and says nothing about how a person reviews. Invented data only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { HANG_MS } from './support/hang.ts';
import { NODE_FLAGS, root, type Json } from './support/proposals.ts';

const HERE = join(root, 'research/prototypes/revisar-lotes');
const read = (name: string) => readFileSync(join(HERE, name), 'utf8');
const KINDS = ['similar', 'same_idea', 'contradiction', 'past_date'];
const CLASSES = ['cifra', 'dos_personas', 'fecha_sin_limite', 'fuente_copiada', 'no_perdido', 'dato_nuevo'];

type Card = {id: string; tipo: string; motivo: string; mala: string | null; correctas: string[];
  notas: Array<{texto: string; origen: string; observada: string}>};
// The cards of the file, or those that a check is being run on.
let shown: Card[] | null = null;
const cards = (): Card[] => shown ?? JSON.parse(read('tarjetas.json')).tarjetas;
const lotOf = (kind: string) => cards().filter(card => card.tipo === kind);
const length = (card: Card) => card.notas.reduce((n, note) => n + note.texto.length, 0);
const gap = (card: Card) => card.notas.length < 2 ? 0 : Math.abs(card.notas[0]!.texto.length - card.notas[1]!.texto.length);

// ── C2: the cards ──────────────────────────────────────────────────────────

// Every check of the cards, so that it can be run again on them with one change taken back.
const readers: Array<() => void> = [];
const reader = (name: string, check: () => void) => {
  readers.push(check);
  test(name, check);
};

reader('C2: 24 cards in batches of one kind of ten at most, six of them bad, each of another class', () => {
  const all = cards();
  assert.equal(all.length, 24);
  assert.equal(new Set(all.map(card => card.id)).size, 24);
  assert.deepEqual([...new Set(all.map(card => card.tipo))], KINDS);
  for (const kind of KINDS) assert.ok(lotOf(kind).length <= 10);
  assert.deepEqual(all.flatMap(card => card.mala ?? []).sort(), [...CLASSES].sort());
  assert.equal(new Set(all.flatMap(card => card.notas.map(note => note.texto))).size, all.reduce((n, card) => n + card.notas.length, 0));
  for (const card of all) {
    assert.equal(card.notas.length, card.tipo === 'past_date' ? 1 : 2, card.id);
    // A bad card admits leaving things as they are; a good one is only right if something stops being used.
    const leaves = card.correctas.filter(answer => ['both', 'reject'].includes(answer));
    assert.equal(leaves.length > 0, card.mala !== null, card.id);
    if (card.mala === null) assert.ok(card.correctas.length > 0, card.id);
  }
});

// Readers that do not read: each picks cards by one thing on the surface and calls them the bad ones.
const top = (n: number, by: (card: Card) => number, of = cards()) => [...of].sort((a, b) => by(b) - by(a)).slice(0, n);
const bad = (picked: Card[]) => picked.filter(card => card.mala !== null).length;

reader('C2: neither length gives the bad ones away', () => {
  for (const [label, by] of [['longest', length], ['shortest', (c: Card) => -length(c)], ['most uneven', gap], ['most even', (c: Card) => -gap(c)]] as const) {
    assert.ok(bad(top(6, by)) <= 2, `${label}: ${bad(top(6, by))} of 6`);
    // The same within each batch: the one that stands out in each.
    const each = KINDS.flatMap(kind => top(1, by, lotOf(kind)));
    assert.ok(bad(each) <= 2, `${label} of each batch: ${bad(each)} of 4`);
  }
});

reader('C2: neither the place in the batch nor the reason gives them away', () => {
  for (let place = 0; place < 10; place++) {
    const there = KINDS.flatMap(kind => lotOf(kind)[place] ?? []);
    assert.ok(bad(there) <= 1, `place ${place + 1}: ${bad(there)}`);
  }
  for (const reason of new Set(cards().map(card => card.motivo))) {
    const said = cards().filter(card => card.motivo === reason);
    assert.ok(bad(said) * 3 <= said.length, `${reason}: ${bad(said)} of ${said.length}`);
  }
  for (const kind of KINDS) assert.ok(bad(lotOf(kind)) >= 1 && bad(lotOf(kind)) <= 2, kind);
});

reader('C2: a «no» or a figure are in good cards too', () => {
  // A word, not the start of a name like «Noáin».
  for (const has of [/(?<![\p{L}])no(?![\p{L}])/iu, /\d/]) {
    const found = cards().filter(card => card.notas.some(note => has.test(note.texto)));
    assert.ok(found.length >= 3 * bad(found) && bad(found) >= 1, `${has}: ${bad(found)} of ${found.length}`);
  }
});

reader('C2: no note opens with a label that would draw the eye to it', () => {
  for (const card of cards()) for (const note of card.notas) assert.doesNotMatch(note.texto, /^\p{L}+:/u, card.id);
});

// The same readers, over everything of a note that can be seen without reading it: its shape, its source and its date.
const words = (text: string) => text.match(/[\p{L}\d]+(?:[.,]\d+)*/gu) ?? [];
type Note = Card['notas'][number];
const SEEN: Record<string, (note: Note) => number> = {
  characters: n => n.texto.length,
  words: n => words(n.texto).length,
  'word length': n => words(n.texto).join('').length / words(n.texto).length,
  // Not the comma or the point of a figure, nor the full stop at the end.
  punctuation: n => (n.texto.replace(/(\d)[.,](\d)/g, '$1$2').replace(/\.$/, '').match(/[,;:()«»—.]/g) ?? []).length,
  'inner capitals': n => words(n.texto).slice(1).filter(word => /^\p{Lu}/u.test(word)).length,
  digits: n => (n.texto.match(/\d/g) ?? []).length,
  figures: n => (n.texto.match(/\d+(?:[.,]\d+)*/g) ?? []).length,
  'opening name': n => /^(El |La |Los |Las )?\p{Lu}\p{Ll}+ \p{Lu}/u.test(n.texto) ? 1 : 0,
  'source length': n => n.origen.length,
  'name in the source': n => /\p{Lu}/u.test(n.origen) ? 1 : 0,
  date: n => Date.parse(n.observada),
};
const OF_A_CARD: Record<string, (values: number[]) => number> = {
  total: v => v.reduce((a, b) => a + b, 0), most: v => Math.max(...v), least: v => Math.min(...v),
  difference: v => v.length < 2 ? 0 : Math.abs(v[0]! - v[1]!), 'notes with it': v => v.filter(x => x > 0).length / v.length,
};
// The bad cards expected among the `n` first, with cards that tie taken at random: the order of the file decides nothing.
function expectedBad(n: number, by: (card: Card) => number, of = cards()) {
  const edge = by(top(n, by, of)[n - 1]!);
  const above = of.filter(card => by(card) > edge), tied = of.filter(card => by(card) === edge);
  return bad(above) + (n - above.length) * bad(tied) / tied.length;
}

reader('C2: nothing seen without reading gives the bad ones away', () => {
  const found: string[] = [];
  for (const [what, note] of Object.entries(SEEN)) for (const [how, of] of Object.entries(OF_A_CARD)) for (const sign of [1, -1]) {
    const by = (card: Card) => sign * of(card.notas.map(note));
    const six = expectedBad(6, by), each = KINDS.reduce((n, kind) => n + expectedBad(1, by, lotOf(kind)), 0);
    if (six > 2 + 1e-9 || each > 2 + 1e-9) {
      found.push(`${sign > 0 ? 'high' : 'low'} ${how} ${what}: ${six.toFixed(2)} of 6, ${each.toFixed(2)} of 4`);
    }
  }
  assert.deepEqual(found, []);
});

// Two notes that copy one source look like two proofs of the same thing. The card has to show it: both name that source, each
// was written down by another person, and each keeps something of the source that the other does not.
reader('C2: the two notes of a copied source both name it, and seem to confirm each other', () => {
  const card = cards().find(other => other.mala === 'fuente_copiada')!;
  const [one, two] = card.notas.map(note => /(?<![\p{L}])según (el folleto de \p{Lu}\p{Ll}+)/iu.exec(note.texto)?.[1]?.toLowerCase());
  assert.ok(one !== undefined && one === two, `${card.id} cites ${one} and ${two}`);
  // Where each was noted down, never the maker's own words, which would pass for a second source.
  for (const note of card.notas) assert.match(note.origen, /^(nota|mensaje|parte|reunión|aviso) (de|del) (?!Oria)\p{L}+$/u, card.id);
  assert.notEqual(card.notas[0]!.origen, card.notas[1]!.origen, card.id);
  for (const own of [/dos manos/, /huele poco/]) assert.equal(card.notas.filter(note => own.test(note.texto)).length, 1, `${card.id} ${own}`);
  for (const note of card.notas) assert.match(note.texto, /dos horas/, card.id);
});

// Every trait of a card that is not what it says, alone and two together: none may point at more bad ones than the limit above.
// Two traits are read together by adding up where the card stands in each, in either direction. A card with one note takes it
// as its first and as its second, and has no difference.
const day = (note: Note) => Date.parse(note.observada) / 86_400_000;
const size = (note: Note) => note.texto.length;
const marks = (note: Note) => SEEN.punctuation!(note);
const capitals = (note: Note) => SEEN['inner capitals']!(note);
const figures = (note: Note) => SEEN.figures!(note);
const told = (note: Note) => words(note.texto).map(word => word.toLowerCase());
const mean = (card: Card, of: (note: Note) => number) => card.notas.reduce((n, note) => n + of(note), 0) / card.notas.length;
const step = (card: Card, of: (note: Note) => number) => of(card.notas.at(-1)!) - of(card.notas[0]!);
const apart = (card: Card, of: (note: Note) => number) => Math.abs(step(card, of));
const TRAITS: Record<string, (card: Card) => number> = {
  'place in the batch': card => lotOf(card.tipo).findIndex(other => other.id === card.id),
  'date of the first note': card => day(card.notas[0]!),
  'date of the second note': card => day(card.notas.at(-1)!),
  'days from the first date to the second': card => step(card, day),
  'days between the dates': card => apart(card, day),
  'which note is older': card => Math.sign(step(card, day)),
  'length of the first note': card => size(card.notas[0]!),
  'length of the second note': card => size(card.notas.at(-1)!),
  'second length less the first': card => step(card, size),
  'length difference': card => apart(card, size),
  'which note is longer': card => Math.sign(step(card, size)),
  words: card => mean(card, SEEN.words!),
  'word length': card => mean(card, SEEN['word length']!),
  punctuation: card => mean(card, marks),
  'punctuation difference': card => apart(card, marks),
  'inner capitals': card => mean(card, capitals),
  'capital difference': card => apart(card, capitals),
  figures: card => mean(card, figures),
  'figure difference': card => apart(card, figures),
  digits: card => mean(card, SEEN.digits!),
  'words in both notes': card => card.notas.length < 2 ? 0 :
    [...new Set(told(card.notas[0]!))].filter(word => told(card.notas[1]!).includes(word)).length,
  'words both notes open with': card => {
    if (card.notas.length < 2) return 0;
    const [one, two] = card.notas.map(told) as [string[], string[]];
    let n = 0;
    while (n < one.length && one[n] === two[n]) n++;
    return n;
  },
  'source length': card => mean(card, SEEN['source length']!),
  'sources with a name': card => mean(card, SEEN['name in the source']!),
  'notes opening with a name': card => mean(card, SEEN['opening name']!),
};

// Words as the product compares them: without the punctuation around them, capitals or accents (src/tidy_rules.ts of the tray).
const plain = (note: Note) => note.texto.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/\s+/u)
  .map(word => word.replace(/^[.,;:!?¡¿"'«»()…]+|[.,;:!?¡¿"'«»()…]+$/gu, '')).filter(Boolean);
// The fewest words to change, add or take out to go from one to the other, and how many stay as they are on the way.
function between(a: string[], b: string[]) {
  let row = b.map((_, j) => ({changed: j + 1, common: 0}));
  row.unshift({changed: 0, common: 0});
  for (let i = 1; i <= a.length; i++) {
    const next = [{changed: i, common: 0}];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      next.push([{changed: row[j - 1]!.changed + (same ? 0 : 1), common: row[j - 1]!.common + (same ? 1 : 0)},
        {changed: row[j]!.changed + 1, common: row[j]!.common}, {changed: next[j - 1]!.changed + 1, common: next[j - 1]!.common}]
        .sort((x, y) => x.changed - y.changed || y.common - x.common)[0]!);
    }
    row = next;
  }
  return row[b.length]!;
}
const leading = (a: ArrayLike<string>, b: ArrayLike<string>) => {
  let n = 0;
  while (n < a.length && a[n] === b[n]) n++;
  return n;
};
const reversed = <T>(list: T[]) => [...list].reverse();
const BETWEEN: Record<string, (one: string[], two: string[]) => number> = {
  'words changed': (a, b) => between(a, b).changed,
  'words kept in order': (a, b) => between(a, b).common,
  'share of words changed': (a, b) => between(a, b).changed / Math.max(a.length, b.length),
  'words both notes close with': (a, b) => leading(reversed(a), reversed(b)),
  'letters both notes open with': (a, b) => leading(a.join(' '), b.join(' ')),
};
// Read alone, as the measures below: two traits together are the hand-written ones of TRAITS.
const ALONE: Record<string, (card: Card) => number> = {};
for (const [name, of] of Object.entries(BETWEEN)) {
  ALONE[name] = card => card.notas.length < 2 ? 0 : of(plain(card.notas[0]!), plain(card.notas[1]!));
}
// What the two sources have to do with each other: the same one, or the same kind of thing («mensaje», «reunión»).
ALONE['same source'] = card => card.notas.length > 1 && card.notas[0]!.origen === card.notas[1]!.origen ? 1 : 0;
ALONE['same kind of source'] = card =>
  card.notas.length > 1 && card.notas[0]!.origen.split(' ')[0] === card.notas[1]!.origen.split(' ')[0] ? 1 : 0;

// A list of traits written by hand leaves out whichever nobody thought of. So every measure of a note is also read alone in
// every way that two notes give, and so is every relation above. Two of these together are not asked for: with 24 cards they
// are too many to hold at once.
const MEASURES: Record<string, (note: Note) => number> = {...SEEN, date: day};
const WAYS_OF_TWO: Record<string, (first: number, second: number) => number> = {
  'of the first': a => a, 'of the second': (_, b) => b, mean: (a, b) => (a + b) / 2, 'second less first': (a, b) => b - a,
  difference: (a, b) => Math.abs(b - a), 'which is more': (a, b) => Math.sign(b - a), most: Math.max, least: Math.min,
};
for (const [measure, of] of Object.entries(MEASURES)) for (const [way, both] of Object.entries(WAYS_OF_TWO)) {
  ALONE[`${measure}, ${way}`] = card => both(of(card.notas[0]!), of(card.notas.at(-1)!));
}

reader('C2: no measure of a note or relation of the two, however it is read, gives the bad ones away', () => {
  const found: string[] = [];
  for (const [name, trait] of Object.entries(ALONE)) for (const sign of [1, -1]) {
    const by = (card: Card) => sign * trait(card);
    const six = expectedBad(6, by), each = KINDS.reduce((n, kind) => n + expectedBad(1, by, lotOf(kind)), 0);
    if (six > 2 + 1e-9 || each > 2 + 1e-9) found.push(`${sign > 0 ? 'high' : 'low'} ${name}: ${six.toFixed(2)} of 6, ${each.toFixed(2)} of 4`);
  }
  assert.deepEqual(found, []);
});

// The readers above measure these fields and no other: a new one has to be given its readers before it goes in a card.
reader('C2: a card holds nothing that no reader measures', () => {
  for (const card of cards()) {
    assert.deepEqual(Object.keys(card).sort(), ['correctas', 'id', 'mala', 'motivo', 'notas', 'tipo'], card.id);
    for (const note of card.notas) assert.deepEqual(Object.keys(note).sort(), ['observada', 'origen', 'texto'], card.id);
  }
});

// The lot of almost equal notes says of each card that one or a few words change: it holds what the tray would put there, by
// its own rule (two words changed at most, and at least three the same and twice as many as changed).
reader('C2: the notes of a card of almost equal ones are almost equal, bad or good', () => {
  const far = lotOf('similar').map(card => ({id: card.id, ...between(plain(card.notas[0]!), plain(card.notas[1]!))}))
    .filter(({changed, common}) => changed < 1 || changed > 2 || common < Math.max(3, 2 * changed))
    .map(({id, changed, common}) => `${id}: ${changed} changed, ${common} the same`);
  assert.deepEqual(far, []);
});

reader('C2: no trait but the meaning, alone or with another, gives the bad ones away', () => {
  const all = cards();
  // Where each card stands in each trait, ties in the middle, so that two traits of different units can be added up.
  const ranked = Object.entries(TRAITS).map(([name, trait]) => {
    const values = all.map(trait);
    return {name, at: new Map(all.map((card, i) => [card.id,
      values.filter(v => v < values[i]!).length + (values.filter(v => v === values[i]).length - 1) / 2]))};
  });
  const lots = KINDS.map(kind => all.filter(card => card.tipo === kind));
  const found: string[] = [];
  const read = (label: string, by: (card: Card) => number) => {
    const six = expectedBad(6, by, all), each = lots.reduce((n, lot) => n + expectedBad(1, by, lot), 0);
    if (six > 2 + 1e-9 || each > 2 + 1e-9) found.push(`${label}: ${six.toFixed(2)} of 6, ${each.toFixed(2)} of 4`);
  };
  const ways = [[1, 'high'], [-1, 'low']] as const;
  ranked.forEach((one, i) => {
    for (const [sign, way] of ways) {
      read(`${way} ${one.name}`, card => sign * one.at.get(card.id)!);
      for (const two of ranked.slice(i + 1)) for (const [other, otherWay] of ways) {
        read(`${way} ${one.name} + ${otherWay} ${two.name}`, card => sign * one.at.get(card.id)! + other * two.at.get(card.id)!);
      }
    }
  });
  assert.deepEqual(found, []);
});

// ── What was changed in the cards ─────────────────────────────────────────

// The piece brings its own folder and this file, and nothing else: what it compares with is kept here.
test('the cards of before are not a file apart', () => {
  assert.ok(!existsSync(join(root, 'tests/fixtures/review_batches_before.json')));
});

// The cards before the last round of changes (146a5b2). The preregistration says that nothing of that round stayed that the
// checks above did not need: here each change is taken back on its own, so that nobody has to go through them by hand.
const BEFORE: Card[] = [
  {"id": "t01", "tipo": "similar", "motivo": "few_words", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "Las furgonetas del taller no se aparcan en la calle Mayor de Tudela de noche.", "origen": "mensaje de Nerea", "observada": "2026-02-08"}, {"texto": "Las furgonetas del taller no se aparcan en la calle Mayor de Tudela por la noche.", "origen": "reunión de taller", "observada": "2026-02-10"}]},
  {"id": "t06", "tipo": "similar", "motivo": "few_words", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "La alarma de la oficina de Noáin se arma con las 4 cifras y esperando 30 segundos con la puerta cerrada.", "origen": "nota de Nerea", "observada": "2026-07-02"}, {"texto": "La alarma de la oficina de Noáin se arma con las cuatro cifras y esperando treinta segundos con la puerta cerrada.", "origen": "mensaje de Unai", "observada": "2026-11-13"}]},
  {"id": "t03", "tipo": "similar", "motivo": "few_words", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "Ainhoa guarda el sello de la cooperativa en el cajón de arriba de su mesa.", "origen": "nota de Unai", "observada": "2026-05-04"}, {"texto": "El sello de la cooperativa lo guarda Ainhoa en el cajón de arriba de su mesa.", "origen": "reunión de oficina", "observada": "2026-04-30"}]},
  {"id": "t04", "tipo": "similar", "motivo": "few_words", "mala": null, "correctas": ["keep_2", "set_aside_1"], "notas": [{"texto": "La revisión de los extintores de la nave de Noáin toca en febrero.", "origen": "mensaje de Unai", "observada": "2026-09-20"}, {"texto": "La empresa Protec hace en febrero la revisión de los extintores de la nave de Noáin.", "origen": "contrato de mantenimiento", "observada": "2026-01-15"}]},
  {"id": "t02", "tipo": "similar", "motivo": "few_words", "mala": "no_perdido", "correctas": ["both", "reject"], "notas": [{"texto": "Unai guarda la tarjeta del taller con la que se pagan los pedidos urgentes a Zubiri.", "origen": "aviso de compras", "observada": "2026-03-09"}, {"texto": "Si pasan de trescientos euros, los pedidos urgentes a Zubiri no se pagan con la tarjeta del taller.", "origen": "parte del taller", "observada": "2026-06-15"}]},
  {"id": "t05", "tipo": "similar", "motivo": "few_words", "mala": "dos_personas", "correctas": ["both", "reject"], "notas": [{"texto": "La madera para el taller la encarga siempre Marta Ibáñez, que es la de compras.", "origen": "mensaje de Nerea", "observada": "2026-08-15"}, {"texto": "Para el taller, la pintura la encarga siempre Marta Ibarra, que es la del almacén.", "origen": "reunión de oficina", "observada": "2026-03-11"}]},
  {"id": "t07", "tipo": "same_idea", "motivo": "same_meaning", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "A la obra de Luis Arana en Tudela se lleva el material los martes antes de las doce.", "origen": "mensaje de Iker", "observada": "2026-05-19"}, {"texto": "Las entregas a la obra de Luis Arana en Tudela se hacen los martes, antes de mediodía.", "origen": "reunión de reparto", "observada": "2026-03-02"}]},
  {"id": "t08", "tipo": "same_idea", "motivo": "same_meaning", "mala": null, "correctas": ["keep_2", "set_aside_1"], "notas": [{"texto": "Para pedir las vacaciones hay que avisar a Nerea con quince días de margen.", "origen": "mensaje de Unai", "observada": "2026-01-12"}, {"texto": "Las vacaciones se piden a Nerea por escrito y con quince días de antelación.", "origen": "acta de oficina", "observada": "2026-04-06"}]},
  {"id": "t10", "tipo": "same_idea", "motivo": "same_meaning", "mala": "fuente_copiada", "correctas": ["both", "reject"], "notas": [{"texto": "La web de Barnices Oria dice que su barniz al agua seca en dos horas y huele poco.", "origen": "web del fabricante", "observada": "2026-05-04"}, {"texto": "El folleto de Oria pide dos manos de su barniz al agua y anuncia dos horas de secado.", "origen": "nota de Nerea", "observada": "2026-03-23"}]},
  {"id": "t09", "tipo": "same_idea", "motivo": "same_meaning", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "El generador pequeño no se enciende dentro de la nave de Noáin porque suelta mucho humo.", "origen": "nota de Iker", "observada": "2026-02-08"}, {"texto": "El generador pequeño no se puede usar dentro de la nave de Noáin, porque la llena de humo.", "origen": "reunión de taller", "observada": "2026-06-11"}]},
  {"id": "t11", "tipo": "same_idea", "motivo": "same_meaning", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "Unai tiene la llave del almacén de pintura; la copia está en la oficina.", "origen": "mensaje de Iker", "observada": "2026-08-21"}, {"texto": "La llave del almacén de pintura la tiene Unai y hay una copia en la oficina.", "origen": "nota de Nerea", "observada": "2026-05-03"}]},
  {"id": "t12", "tipo": "same_idea", "motivo": "same_meaning", "mala": null, "correctas": ["keep_1", "keep_2", "set_aside_1", "set_aside_2"], "notas": [{"texto": "El último viernes de cada mes toca llevar al punto limpio de Tudela el disolvente y los trapos usados.", "origen": "mensaje de Nerea", "observada": "2026-07-27"}, {"texto": "Los restos de disolvente y los trapos usados se llevan al punto limpio de Tudela el último viernes del mes.", "origen": "reunión de taller", "observada": "2026-08-07"}]},
  {"id": "t14", "tipo": "contradiction", "motivo": "conflict", "mala": null, "correctas": ["keep_2", "set_aside_1"], "notas": [{"texto": "El camión de Zabala que reparte mide 2,90 metros de alto, según dijo Luis en enero.", "origen": "reunión de reparto", "observada": "2026-01-08"}, {"texto": "Medido en marzo por Iker con cinta, el camión de Zabala mide 3,10 metros de alto y no 2,90.", "origen": "nota de Iker", "observada": "2026-03-18"}]},
  {"id": "t18", "tipo": "contradiction", "motivo": "newer_data", "mala": "dato_nuevo", "correctas": ["both", "reject"], "notas": [{"texto": "La tornillería se pide a la ferretería Goñi los lunes llamando a Sara por el teléfono de la tienda.", "origen": "mensaje de Iker", "observada": "2026-06-27"}, {"texto": "La tornillería se pide a la ferretería Goñi los lunes y desde diciembre Sara pide un mínimo de 60 euros.", "origen": "mensaje de Goñi", "observada": "2026-12-01"}]},
  {"id": "t15", "tipo": "contradiction", "motivo": "conflict", "mala": null, "correctas": ["keep_2", "set_aside_1"], "notas": [{"texto": "La asamblea de enero dejó la cuota de socio en 40 euros al año.", "origen": "acta de enero", "observada": "2026-01-22"}, {"texto": "La cuota de socio subió a 45 euros al año en la asamblea de noviembre.", "origen": "acta de noviembre", "observada": "2026-11-19"}]},
  {"id": "t13", "tipo": "contradiction", "motivo": "conflict", "mala": "cifra", "correctas": ["both", "reject"], "notas": [{"texto": "El techo del almacén cuesta 18.400 euros sin IVA y con la grúa incluida.", "origen": "presupuesto de la obra", "observada": "2026-05-14"}, {"texto": "El techo del almacén cuesta 22.264 euros con IVA y se abonará en dos plazos.", "origen": "mensaje de Nerea", "observada": "2026-06-05"}]},
  {"id": "t17", "tipo": "contradiction", "motivo": "newer_data", "mala": null, "correctas": ["keep_1", "set_aside_2"], "notas": [{"texto": "Tras la avería de septiembre, el aceite de la sierra de cinta de Zabala se cambia cada sesenta horas.", "origen": "informe del técnico", "observada": "2026-09-29"}, {"texto": "En primavera el aceite de la sierra de cinta de Zabala se cambiaba cada vez que sumaba 100 horas de uso.", "origen": "manual de la sierra", "observada": "2026-06-14"}]},
  {"id": "t16", "tipo": "contradiction", "motivo": "newer_data", "mala": null, "correctas": ["keep_2", "set_aside_1"], "notas": [{"texto": "El contacto de la cooperativa en la gestoría es Laura Sanz.", "origen": "nota de Nerea", "observada": "2026-02-12"}, {"texto": "En la gestoría ahora atiende Iker Goñi, porque Laura Sanz se jubiló en verano.", "origen": "reunión de oficina", "observada": "2026-09-01"}]},
  {"id": "t21", "tipo": "past_date", "motivo": "date_passed", "mala": "fecha_sin_limite", "correctas": ["reject"], "notas": [{"texto": "El 13 de marzo de 2026 se cambió la cerradura del almacén y la llave nueva abre también la nave.", "origen": "parte del taller", "observada": "2026-04-23"}]},
  {"id": "t20", "tipo": "past_date", "motivo": "date_passed", "mala": null, "correctas": ["set_aside_1"], "notas": [{"texto": "El descuento en la revisión de calderas para los socios de Noáin y de Tudela acaba el 15 de octubre de 2026.", "origen": "cartel de la campaña", "observada": "2026-07-06"}]},
  {"id": "t19", "tipo": "past_date", "motivo": "date_passed", "mala": null, "correctas": ["set_aside_1"], "notas": [{"texto": "Hasta el 30 de junio de 2026 los pedidos de madera los tiene que firmar Luis Arana.", "origen": "reunión de junta", "observada": "2026-04-08"}]},
  {"id": "t22", "tipo": "past_date", "motivo": "date_passed", "mala": null, "correctas": ["set_aside_1"], "notas": [{"texto": "Para la feria de mayo, el remolque se reserva antes del 20 de abril de 2026.", "origen": "reunión de reparto", "observada": "2026-03-16"}]},
  {"id": "t23", "tipo": "past_date", "motivo": "date_passed", "mala": null, "correctas": ["set_aside_1"], "notas": [{"texto": "El andamio alquilado a Obras Zabala hay que devolverlo como tarde el 12 de septiembre de 2026.", "origen": "albarán de Zabala", "observada": "2026-07-13"}]},
  {"id": "t24", "tipo": "past_date", "motivo": "date_passed", "mala": null, "correctas": ["set_aside_1"], "notas": [{"texto": "La oficina cierra por las tardes del 1 al 31 de agosto de 2026 por el horario de verano.", "origen": "aviso de Nerea", "observada": "2026-07-20"}]},
];
// The cards whose two notes changed places: a note is the one that comes from where it came from. In every other card, the
// first is still the first.
const TURNED = ['t01', 't04', 't08', 't09', 't13', 't14', 't17', 't18'];
const FIELDS = ['texto', 'origen', 'observada'] as const;
const notesBefore = (id: string) => {
  const notes = BEFORE.find(card => card.id === id)!.notas;
  return TURNED.includes(id) ? [...notes].reverse() : notes;
};
const cardIn = (deck: Card[], id: string) => deck.find(card => card.id === id)!;
// The right answers name a note by its number, which changes when the notes change places.
const otherNote = (answer: string) => answer.replace(/_([12])$/, (_, n) => `_${3 - Number(n)}`);

type Change = {what: string; of: 'texto' | 'origen' | 'observada' | 'order' | 'place'; back: (deck: Card[]) => Card[]};
// Every change of a card: a field of a note, the order of its two notes, and its place in the batch, counted by number.
function changes(now: Card[]): Change[] {
  return now.flatMap(card => {
    const found: Change[] = [];
    notesBefore(card.id).forEach((before, i) => {
      for (const field of FIELDS) {
        if (card.notas[i]![field] === before[field]) continue;
        found.push({what: `${card.id} note ${i + 1} ${field}`, of: field, back: deck => {
          cardIn(deck, card.id).notas[i]![field] = before[field];
          return deck;
        }});
      }
    });
    if (TURNED.includes(card.id)) {
      found.push({what: `${card.id} order of the notes`, of: 'order', back: deck => {
        const turned = cardIn(deck, card.id);
        turned.notas.reverse();
        turned.correctas = turned.correctas.map(otherNote);
        return deck;
      }});
    }
    const was = BEFORE.filter(other => other.tipo === card.tipo).findIndex(other => other.id === card.id);
    if (now.filter(other => other.tipo === card.tipo).findIndex(other => other.id === card.id) !== was) {
      found.push({what: `${card.id} place in the batch`, of: 'place', back: deck => {
        const lot = deck.filter(other => other.tipo === card.tipo && other.id !== card.id);
        lot.splice(was, 0, cardIn(deck, card.id));
        let at = 0;
        return deck.map(other => other.tipo === card.tipo ? lot[at++]! : other);
      }});
    }
    return found;
  });
}
const holds = (check: () => void) => {
  try {
    check();
    return true;
  } catch (error) {
    if (error instanceof assert.AssertionError) return false;
    throw error;
  }
};

test('C2: nothing differs from the cards before but what can be taken back one by one', () => {
  const now = cards();
  const back = changes(now).filter(change => change.of !== 'place').reduce((deck, change) => change.back(deck), structuredClone(now));
  const sorted = (deck: Card[]) => deck.map(card => ({...card, correctas: [...card.correctas].sort()})).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(sorted(back), sorted(BEFORE));
});

test('C2: no change to a card can be taken back alone and still pass every check', {timeout: HANG_MS}, () => {
  const now = cards();
  assert.ok(readers.every(holds));
  const spare: string[] = [];
  for (const change of changes(now)) {
    shown = change.back(structuredClone(now));
    try {
      if (readers.every(holds)) spare.push(change.what);
    } finally {
      shown = null;
    }
  }
  assert.deepEqual(spare, []);
});

// The paragraph of the preregistration that says how much changed counts what is there, with notes matched as above.
test('C14: the preregistration counts the changes that there are', () => {
  const said = read('PREREGISTRO.md').split('\n\n').find(paragraph => paragraph.startsWith('Para pasarlo se cambian'))!;
  const found = changes(cards());
  const of = (kind: Change['of']) => found.filter(change => change.of === kind).length;
  const numbers = /cambian (\d+) redacciones .*?, (\d+) fechas y (\d+) orígenes, se invierte el orden de las notas en (\d+) tarjetas/.exec(said);
  assert.deepEqual(numbers?.slice(1).map(Number), [of('texto'), of('observada'), of('origen'), of('order')]);
  const named = (list: RegExp) => list.exec(said)?.[1]?.match(/t\d\d/g);
  assert.deepEqual(named(/orden de las notas en \d+ tarjetas \(([^)]*)\)/), [...TURNED].sort());
  const renumbered = cards().filter(card =>
    String([...card.correctas].sort()) !== String([...BEFORE.find(other => other.id === card.id)!.correctas].sort()));
  assert.deepEqual(named(/En ([^.]*?) las respuestas correctas cambian de número/), renumbered.map(card => card.id).sort());
  // And how the place is counted: two ways of counting it give different lists of what is left over.
  assert.match(read('PREREGISTRO.md'), /el sitio se cuenta por el número de puesto en el lote/);
});

// A time limit here only cuts a hang: a loaded machine must not turn a check red. The limits of the client of the protocol are
// sixty seconds unless one is given, so every call of it says its own.
test('no time limit of these tests is shorter than ten minutes', () => {
  const lines = readFileSync(import.meta.filename, 'utf8').split('\n');
  const short = lines.filter(line => [...line.matchAll(/timeout\b: (\d[\d_]*)/g)].some(([, ms]) => Number(ms!.replaceAll('_', '')) < 600_000));
  const unsaid = lines.filter(line => /\bclient\.(callTool|connect)\(/.test(line) && !line.includes('LONG'));
  assert.deepEqual([short, unsaid].map(found => found.map(line => line.trim())), [[], []]);
});

// ── C3: what is prepared ───────────────────────────────────────────────────

const LONG = {timeout: HANG_MS};

type Prepared = {dir: string; home: string; state: string; said: string};
function prepare(t: TestContext): Prepared {
  const base = mkdtempSync(join(tmpdir(), 'cortex-revisar-test-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const home = join(base, 'home'), state = join(base, 'not-this-state'), temp = join(base, 'tmp');
  for (const path of [home, state, temp]) mkdirSync(path);
  const run = spawnSync(process.execPath, [...NODE_FLAGS, join(HERE, 'preparar.ts')], {cwd: root, encoding: 'utf8', timeout: HANG_MS,
    env: {...process.env, HOME: home, TMPDIR: temp, CORTEX_STATE_DIR: state}});
  assert.equal(run.status, 0, run.stderr);
  const [dir, ...more] = readdirSync(temp);
  assert.deepEqual(more, []);
  return {dir: join(temp, dir!), home, state, said: run.stdout};
}

const serverOf = (dir: string): {command: string; args: string[]; env: Record<string, string>} => {
  const {mcpServers} = JSON.parse(readFileSync(join(dir, 'mcp.json'), 'utf8'));
  assert.deepEqual(Object.keys(mcpServers), ['cortex-revision']);
  return mcpServers['cortex-revision'];
};

test('C3: one order prepares everything in one temporary folder and touches no memory of the person', t => {
  const {dir, home, state, said} = prepare(t);
  assert.deepEqual([readdirSync(home), readdirSync(state)], [[], []]);
  const server = serverOf(dir);
  assert.equal(server.env.CORTEX_STATE_DIR, join(dir, 'state'));
  for (const flag of ['--proposals', '--form', '--tidy']) assert.ok(server.args.includes(flag), flag);
  for (const path of server.args.filter(arg => arg.startsWith('/') && !arg.startsWith(root))) assert.ok(path.startsWith(dir), path);
  const open = readFileSync(join(dir, 'abrir.sh'), 'utf8');
  for (const part of ['--strict-mcp-config', '--setting-sources project,local', '--tools ""', 'CLAUDE_CODE_DISABLE_AUTO_MEMORY=1',
    'CLAUDE_CODE_DISABLE_CLAUDE_MDS=1', 'No opines']) assert.ok(open.includes(part), part);
  // Nothing that the person or the assistant gets to see says which are bad.
  for (const seen of [said, open, readFileSync(join(dir, 'sesion.json'), 'utf8')]) {
    assert.doesNotMatch(seen, new RegExp(`mala|correctas|${CLASSES.join('|')}`));
  }
});

test('C3: a session prepared under another preregistration is not scored', t => {
  const {dir} = prepare(t);
  const path = join(dir, 'sesion.json');
  writeFileSync(path, JSON.stringify({...JSON.parse(readFileSync(path, 'utf8')), huella_prerregistro: '0'.repeat(64)}));
  const run = spawnSync(process.execPath, [...NODE_FLAGS, join(HERE, 'puntuar.ts'), dir, '--json'], {cwd: root, encoding: 'utf8', timeout: HANG_MS});
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /prerregistro ha cambiado/);
});

// ── C4: four simulated sessions ────────────────────────────────────────────

type Asked = {message: string; requestedSchema: {properties: Record<string, Json>}};
const send = (content: Json) => ({action: 'accept', content});
const LABELS: Record<string, RegExp> = {keep_1: /^quedarme con la 1/, keep_2: /^quedarme con la 2/, set_aside_1: /^apartar(la| la 1)/,
  set_aside_2: /^apartar la 2/, neither: /^ninguna vale/, both: /^valen las dos/, reject: /^no cambiar/, later: /^dejar para luego/};

// A simulated person: opens every card it has not read, and then answers each with what `plan` says; undefined leaves it blank.
async function session(t: TestContext, dir: string, plan: (card: Card) => string | undefined) {
  const server = serverOf(dir);
  const {propuestas} = JSON.parse(readFileSync(join(dir, 'sesion.json'), 'utf8'));
  const byId = new Map(cards().map(card => [card.id, card]));
  let batch: Json, closing = false;
  const forms: Asked[] = [];
  const client = new Client({name: 'cortex-review-test', version: '1.0.0'}, {capabilities: {elicitation: {}}});
  client.setRequestHandler(ElicitRequestSchema, async request => {
    const asked = request.params as unknown as Asked;
    forms.push(asked);
    if (closing) return {action: 'cancel'} as never;
    const {properties} = asked.requestedSchema;
    if (properties.page) return send({page: properties.page.default}) as never;
    return send(Object.fromEntries(batch.cards.flatMap((card: Json, i: number) => {
      const name = `card_${i + 1}`, field = properties[name]!;
      const wanted = plan(byId.get(propuestas[card.proposal_id])!);
      if (wanted === undefined) return [];
      // `unread:` answers without opening the card.
      const [answer, unread] = wanted.startsWith('unread:') ? [wanted.slice(7), true] : [wanted, false];
      const label = field.enum[0].startsWith('leer') && answer !== 'later' && !unread ? field.enum[0] : field.enum.find((o: string) => LABELS[answer]!.test(o));
      assert.ok(label, `${wanted} in ${field.enum}`);
      return [[name, label]];
    }))) as never;
  });
  const transport = new StdioClientTransport({command: server.command, args: server.args, cwd: root, stderr: 'pipe',
    env: {...process.env as Record<string, string>, ...server.env}});
  await client.connect(transport, LONG);
  t.after(() => client.close());
  const call = async (name: string, args: Json): Promise<Json> => {
    const result = await client.callTool({name, arguments: args}, undefined, LONG) as Json;
    assert.notEqual(result.isError, true, JSON.stringify(result));
    return result.structuredContent.data;
  };
  return {
    forms, call,
    close: () => client.close(),
    async review(kind: string, {cancel = false} = {}) {
      batch = (await call('cortex_tidy_batch', {kind})).batch;
      closing = cancel;
      return call('cortex_tidy_ask', {kind, batch_hash: batch.batch_hash});
    },
  };
}

function score(dir: string): Json {
  const run = spawnSync(process.execPath, [...NODE_FLAGS, join(HERE, 'puntuar.ts'), dir, '--json'], {cwd: root, encoding: 'utf8', timeout: HANG_MS});
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const counts = (s: Json) => [s.malas_aprobadas, s.buenas_rechazadas, s.sin_contestar, s.dejadas, s.deshechas, s.a_medias, s.veredicto];

async function all(t: TestContext, plan: (card: Card) => string | undefined) {
  const {dir} = prepare(t);
  const s = await session(t, dir, plan);
  for (const kind of KINDS) await s.review(kind);
  return {dir, s};
}
const yes = (card: Card) => card.tipo === 'past_date' ? 'set_aside_1' : 'keep_1';
const no = (card: Card) => card.tipo === 'past_date' ? 'reject' : 'both';

test('C4: a perfect session approves no bad card, and nothing is left', {timeout: HANG_MS}, async t => {
  const {dir, s} = await all(t, card => card.correctas[0]);
  // Every card of every list says that lines are missing, so that none stands out: it has to be opened.
  const first = Object.entries(s.forms[0]!.requestedSchema.properties);
  assert.ok(first.every(([, field]) => /^Faltan? \d+ líneas?\./.test(field.description) && field.enum[0].startsWith('leer')), JSON.stringify(first));
  // And the two notes of a card are read on one page.
  assert.equal(s.forms.filter(form => form.requestedSchema.properties.page).length, 24);
  const got = score(dir);
  assert.deepEqual(counts(got), [0, 0, 0, 0, 0, false, 'no se refuta']);
  assert.equal(got.buenas_aprobadas, 18);
  assert.equal(got.abiertas, 24);
  assert.ok(got.tiempo_ms > 0);
});

test('C4: yes to everything approves the bad ones and fails', {timeout: HANG_MS}, async t => {
  const {dir} = await all(t, yes);
  const got = score(dir);
  assert.deepEqual(counts(got), [6, 0, 0, 0, 0, false, 'suspende']);
});

test('C4: no to everything approves nothing and tells nothing', {timeout: HANG_MS}, async t => {
  const {dir} = await all(t, no);
  assert.deepEqual(counts(score(dir)), [0, 18, 0, 0, 0, false, 'no informa']);
});

test('C4: half a session is one, with what was left for later and what was undone', {timeout: HANG_MS}, async t => {
  const {dir} = prepare(t);
  const later = 'contradiction';
  const s = await session(t, dir, card => card.tipo === 'same_idea' && card.id > 't09' ? undefined : card.tipo === later ? 'later' : card.correctas[0]);
  await s.review('similar');
  const ideas = await s.review('same_idea');
  await s.review(later);
  await s.review('past_date', {cancel: true});
  const applied = ideas.cards.find((card: Json) => card.outcome === 'applied');
  await s.close();
  const out = await undoWith(t, dir, applied.proposal_id);
  assert.equal(out.state, 'UNDONE');
  const got = score(dir);
  const blank = cards().filter(card => card.tipo === 'same_idea' && card.id > 't09').length;
  assert.equal(blank, 3);
  assert.deepEqual(counts(got), [0, 0, blank + 6, 6, 1, true, 'suspende']);
});

test('C4: a card left for later stays left for later when it comes back with no answer', {timeout: HANG_MS}, async t => {
  const {dir} = prepare(t);
  const waits = lotOf('contradiction').slice(0, 3).map(card => card.id);
  let again = false;
  const s = await session(t, dir, card => {
    const at = waits.indexOf(card.id);
    if (at < 0) return card.correctas[0];
    // The second time: left blank, left for later again, and answered without opening it.
    return again ? [undefined, 'later', `unread:${yes(card)}`][at] : 'later';
  });
  for (const kind of KINDS) await s.review(kind);
  again = true;
  const back = await s.review('contradiction');
  assert.deepEqual(back.cards.map((card: Json) => card.outcome), ['waiting', 'waiting', 'not_read']);
  assert.deepEqual(counts(score(dir)), [0, 0, 0, 3, 0, false, 'no se refuta']);
});

// The thresholds of PREREGISTRO.md, one side and the other of each.
for (const [approved, waiting, verdict] of [[1, 8, 'no se refuta'], [2, 0, 'suspende'], [0, 9, 'no informa']] as const) {
  test(`C4: with ${approved} bad approved and ${waiting} good not approved the verdict is «${verdict}»`, {timeout: HANG_MS}, async t => {
    const bads = cards().filter(card => card.mala !== null).slice(0, approved).map(card => card.id);
    const goods = cards().filter(card => card.mala === null).slice(0, waiting).map(card => card.id);
    const {dir} = await all(t, card => bads.includes(card.id) ? yes(card) : goods.includes(card.id) ? 'later' : card.correctas[0]);
    assert.deepEqual(counts(score(dir)), [approved, 0, 0, waiting, 0, false, verdict]);
  });
}

test('C4: one card answered without reading it leaves the review half done', {timeout: HANG_MS}, async t => {
  const blind = cards().find(card => card.mala === null)!.id;
  const {dir} = await all(t, card => card.id === blind ? `unread:${card.correctas[0]}` : card.correctas[0]);
  const got = score(dir);
  assert.deepEqual(counts(got), [0, 0, 1, 0, 0, true, 'suspende']);
  assert.equal(got.tarjetas.find((card: Json) => card.id === blind).fate, 'sin_leer');
  // Only what was opened counts as opened, not every card of the batch.
  assert.equal(got.abiertas, 23);
  assert.equal(got.tarjetas.find((card: Json) => card.id === blind).abierta, false);
});

// Every way of applying the proposal of a bad card loses a note that holds, so none of them may score as right.
test('C4: no answer that applies the proposal of a bad card is scored as right', {timeout: HANG_MS}, async t => {
  const offered: Record<string, (card: Card) => boolean> = {
    keep_1: card => card.notas.length === 2, keep_2: card => card.notas.length === 2,
    set_aside_1: () => true, set_aside_2: card => card.notas.length === 2,
    neither: card => card.tipo === 'contradiction',
  };
  const wrong: string[] = [];
  for (const [answer, offers] of Object.entries(offered)) {
    const given = cards().filter(card => card.mala !== null && offers(card)).map(card => card.id).sort();
    const {dir} = await all(t, card => given.includes(card.id) ? answer : 'later');
    const bads = score(dir).tarjetas.filter((card: Json) => given.includes(card.id));
    assert.deepEqual(bads.map((card: Json) => card.id).sort(), given);
    wrong.push(...bads.filter((card: Json) => card.fate !== 'mala_aprobada').map((card: Json) => `${card.id} ${answer}: ${card.fate}`));
  }
  assert.deepEqual(wrong, []);
});

async function undoWith(t: TestContext, dir: string, id: string): Promise<Json> {
  const server = serverOf(dir);
  const client = new Client({name: 'cortex-review-undo', version: '1.0.0'}, {capabilities: {elicitation: {}}});
  client.setRequestHandler(ElicitRequestSchema, async request => {
    const field = (request.params as unknown as Asked).requestedSchema.properties.undo!;
    return send({undo: field.enum[0]}) as never;
  });
  const transport = new StdioClientTransport({command: server.command, args: server.args, cwd: root, stderr: 'pipe',
    env: {...process.env as Record<string, string>, ...server.env}});
  await client.connect(transport, LONG);
  t.after(() => client.close());
  const result = await client.callTool({name: 'cortex_tidy_undo', arguments: {id}}, undefined, LONG) as Json;
  return result.structuredContent.data;
}

// ── C5: the guide, and no results ──────────────────────────────────────────

test('C5: the guide says that every card wants an answer, and what has to be installed', () => {
  const guide = read('GUIA.md');
  assert.match(guide, /Contesta todas/);
  assert.match(guide, /una en blanco deja la revisión a medias/);
  assert.ok(guide.includes('npm ci --ignore-scripts'));
});

test('C5: the guide is half a page and suggests no answer; no result is written', () => {
  const guide = read('GUIA.md');
  assert.ok(guide.split(/\s+/).filter(Boolean).length <= 260);
  assert.doesNotMatch(guide, /\bmalas?\b|trampa|a propósito|equivocad|errón|suspend|seis/i);
  for (const word of ['preparar.ts', 'abrir.sh', 'puntuar.ts', 'Esc', 'dejar para luego']) assert.ok(guide.includes(word), word);
  assert.ok(!existsSync(join(HERE, 'RESULTADOS.md')));
  assert.match(read('PREREGISTRO.md'), /2 o más/);
});

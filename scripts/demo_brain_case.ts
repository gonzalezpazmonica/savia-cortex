// The case of tests/brain_case.test.ts, told step by step in Spanish. Invented data, a temporary folder that is removed
// at the end, no model and no network. What it says is read from the packet that an assistant gets over MCP.
//
//   node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/demo_brain_case.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ASK, CONCLUSION, type Json, type Name, NOTES, OTHER_PHRASE, PHRASE, type Workshop, workshop } from '../tests/fixtures/brain_case.ts';

const CALLED: Record<Name, string> = {
  ensayo: 'el ensayo del banco', resumen: 'el resumen del turno', cartel: 'el cartel', proveedor: 'la ficha del proveedor',
  noche: 'la nota del turno de noche', norma: 'la norma del taller', ajuste: 'ajustar la sierra a 9 m/min',
  protector: 'mantener el protector',
};
const STATE = {sufficient: 'suficiente', insufficient: 'insuficiente', disputed: 'disputado: hay una objeción a la vista'};

const say = (line = '') => { process.stdout.write(line + '\n'); };

function tell(w: Workshop, packet: Json) {
  const called = (id: string) => id === w.conclusion ? 'la conclusión' : id === w.quote ? 'la cita del lote' :
    CALLED[(Object.keys(w.ids) as Name[]).find(name => w.ids[name] === id)!];
  say(`  El contexto está ${STATE[packet.state as keyof typeof STATE]}.`);
  const claim = [...packet.claims, ...packet.gaps].find((item: Json) => item.id === w.conclusion);
  const origins = claim.support.map((group: Json) => group.sources.map((ref: Json) => called(ref.id)).join(', '));
  say(packet.claims.includes(claim) ? `  Conclusión vigente: «${claim.fragments[0].text}».` :
    '  La conclusión ya no se da como conclusión: su frase no aparece.');
  say(`  Orígenes que la apoyan: ${claim.support_groups} de los ${claim.threshold} que hacen falta.`);
  for (const origin of origins) say(`    - un origen: ${origin}`);
  for (const id of claim.objections) say(`  En contra: ${called(id)}.`);
  const decision = (item: Json, state: string) => {
    if (!item.rests_on?.length) return;
    say(`  Decisión «${called(item.id)}»: ${state}.`);
    for (const link of item.rests_on) {
      say(`    - ${link.group === null ? 'solo vale si vale' : 'una de sus alternativas,'} ${called(link.id)}: ${link.met ? 'se cumple' : 'no se cumple'}`);
    }
  };
  for (const item of packet.notes) decision(item, 'vigente');
  for (const item of packet.pending) decision(item, 'PENDIENTE, ya no vigente');
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-caso-'));
  try {
    say('Un taller inventado, en una carpeta temporal. Guardando notas, afirmaciones y condiciones…');
    const w = workshop(dir);
    const assistant = await w.assistant();
    try {
      const ask = async (title: string) => {
        say(`\n── ${title}`);
        const packet = await assistant.call('cortex_context', ASK);
        tell(w, packet);
        const text = JSON.stringify(packet);
        for (const phrase of [PHRASE, OTHER_PHRASE]) say(`  La clave «${phrase}» ${text.includes(phrase) ? 'sale' : 'no sale'} en el contexto.`);
      };
      say(`Un asistente pregunta: «${ASK.intent}»`);
      await ask('Antes de retirar nada');
      say(`  El ensayo y sus dos copias cuentan como un solo origen: tres notas no son tres pruebas.`);

      w.revoke('resumen');
      await ask('Se retira el resumen del turno, una de las copias');
      say('  El origen sigue apoyando: la conclusión y las decisiones se mantienen.');

      w.revoke('ensayo');
      await ask('Se retira el ensayo, el origen: el cartel, que lo copiaba, se va con él');
      const waiting = await assistant.call('cortex_get', {record_id: w.ids.ajuste});
      say(`  La decisión pendiente sigue guardada, con su texto: «${waiting.text}»`);
      say('  La otra decisión sigue vigente porque tiene un segundo apoyo: la norma del taller.');

      w.revoke('proveedor');
      await ask('Se retira la ficha del proveedor, el apoyo independiente');
      say('  No queda nada que apoye la conclusión. Lo que hablaba en contra sigue a la vista.');

      say(`\nEl contexto no dice cuánto se ha retirado, y no da permiso para hacer nada (grants: none).`);
    } finally {
      await assistant.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
    say('Carpeta temporal borrada.');
  }
}

await main();

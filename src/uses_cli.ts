// `cortex uses`, SC-031: which notes of a project were delivered most and which never, by reference, and setting the
// counts to zero after a yes written in the terminal. It shows no text of a note and says nothing about them.
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { CortexError } from './errors.ts';
import { isExpired, loadIdentity } from './identity.ts';
import { visible } from './proposal_view.ts';
import { Store } from './store.ts';
import * as uses from './uses.ts';

export const USES_USAGE = `Usage: cortex uses <scope.json> <database> [--project <name>]
       cortex uses forget <scope.json> <database> [--project <name>]
`;
const YES = 'borrar';
const SHOWN = 20;

type Io = {out: (text: string) => void; err: (text: string) => void; ask?: (question: string) => Promise<string>};

function terminal(): Io {
  return {
    out: text => { process.stdout.write(text); },
    err: text => { process.stderr.write(text); },
    ...(process.stdin.isTTY && process.stdout.isTTY && {ask: async (question: string) => {
      const reader = createInterface({input: process.stdin, output: process.stdout});
      try { return await reader.question(question); } finally { reader.close(); }
    }}),
  };
}

const shown = (value: string) => visible(value, true).shown;

// Who is asked is who is at the terminal: the caller cannot answer for them.
export async function usesCommand(args: string[]) {
  const io = terminal();
  const forgetting = args[0] === 'forget';
  const [scopePath, database, flag, project, ...more] = forgetting ? args.slice(1) : args;
  if (!scopePath || !database || more.length > 0 || (flag !== undefined && (flag !== '--project' || !project))) {
    io.err(USES_USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    const identity = loadIdentity(scopePath);
    if (isExpired(identity)) throw new CortexError('IDENTITY_EXPIRED');
    const {scope} = identity;
    if (!existsSync(database)) throw new CortexError('UNAVAILABLE', 'there is no database at that path');
    const where = project === undefined ? 'de todo el espacio' : `del proyecto «${shown(project)}»`;
    const store = new Store(database, true);
    try {
      const notes = store.reader(scope).usage(project === undefined ? {} : {project});
      if (forgetting) {
        if (!io.ask) throw new CortexError('INVALID_INPUT', 'this command asks in a terminal before it deletes, and there is none');
        const answer = await io.ask(`Se van a poner a cero las cuentas de entregas ${where}. Las notas no cambian, ` +
          `y las cuentas no se pueden recuperar. Escribe «${YES}» para hacerlo: `);
        if (answer.trim() !== YES) {
          io.out('No se ha borrado nada.\n');
          return;
        }
        // Also of the notes of the project that are not in force now.
        const ids = project === undefined ? undefined : store.projectNotes(scope.namespace, project);
        io.out(`Cuentas puestas a cero: ${uses.forget(database, scope.namespace, ids)}.\n`);
        return;
      }
      const reference = (note: typeof notes[number]) => `${shown(note.source_ref)} (${shown(note.record_id)})`;
      const used = notes.filter(note => note.times > 0).sort((a, b) => b.times - a.times);
      const never = notes.filter(note => note.times === 0);
      io.out(`Entregas en esta máquina de las notas ${where}. Solo sirven para ordenar: no se borra ni se oculta nada. Los días son los de UTC.\n`);
      io.out(used.length === 0 ? 'Más entregadas: ninguna todavía.\n' : `Más entregadas (${Math.min(used.length, SHOWN)} de ${used.length}):\n`);
      for (const note of used.slice(0, SHOWN)) {
        io.out(`  - ${note.times} ${note.times === 1 ? 'vez' : 'veces'}, la última el ${note.last_day}: ${reference(note)}\n`);
      }
      io.out(`Sin ninguna entrega: ${never.length}.\n`);
      for (const note of never) io.out(`  - ${reference(note)}\n`);
    } finally {
      for (const warning of store.warnings) io.err(JSON.stringify(warning) + '\n');
      store.close();
    }
  } catch (error) {
    const code = error instanceof CortexError ? error.code : 'UNAVAILABLE';
    const detail = error instanceof CortexError ? error.detail : undefined;
    io.err(JSON.stringify({error: code, ...(detail === undefined ? {} : {detail})}) + '\n');
    process.exitCode = 1;
  }
}

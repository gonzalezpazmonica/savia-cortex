// PreToolUse hook of the harness of the notes measurement: `Read`, `Grep` and `Glob` stay inside the folder of
// notes. Exit 2 blocks the call, so anything unexpected blocks too.
//
//   node --experimental-strip-types guardia.ts <folder of notes> <log>   (the call, as JSON, on stdin)
import { appendFileSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const TOOLS = ['Read', 'Grep', 'Glob'];

/** The path with every link resolved; what does not exist yet hangs from its closest parent that does. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(path) === path) throw error;
    return join(real(dirname(path)), basename(path));
  }
}

/** Whether a call of one of the three tools only touches what is under `root`. */
export function inside(root: string, tool: string, input: any): boolean {
  if (!TOOLS.includes(tool)) return false;
  const top = realpathSync(root);
  // Blanks around a name are refused: a client that trims them would read another one than the one checked here.
  const under = (path: unknown) => {
    if (typeof path !== 'string' || path !== path.trim() || path.startsWith('~') || path.includes('\0')) return false;
    // `..` is refused as written: after a link it does not mean what `resolve` makes of it.
    if (path.split(/[/\\]/).includes('..')) return false;
    const full = real(resolve(top, path));
    return full === top || full.startsWith(top + sep);
  };
  if (tool === 'Read') return under(input?.file_path);
  if (input?.path !== undefined && !under(input.path)) return false;
  // The pattern of Grep is a regular expression; its `glob` and the pattern of Glob name files.
  const names = tool === 'Glob' ? input?.pattern : input?.glob ?? '';
  if (typeof names !== 'string' || names !== names.trim() || names.includes('..') || names.startsWith('~')) return false;
  return !/(^|[{,\s])\//.test(names) || (names.startsWith('/') && under(names.split(/[*?[{]/)[0]));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const [root, log] = process.argv.slice(2);
    const call = JSON.parse(readFileSync(0, 'utf8'));
    const allowed = inside(root, call.tool_name, call.tool_input);
    appendFileSync(log, JSON.stringify({tool: call.tool_name, allowed}) + '\n');
    // Saying nothing leaves the decision to the client: this hook never grants anything.
    if (!allowed) {
      console.log(JSON.stringify({hookSpecificOutput: {hookEventName: 'PreToolUse', permissionDecision: 'deny',
        permissionDecisionReason: 'Fuera de la carpeta de notas.'}}));
    }
  } catch {
    console.error('guardia: llamada no comprobable');
    process.exit(2);
  }
}

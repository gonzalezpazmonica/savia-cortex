// What looks like a password or a key, by one line of a text, so that it neither leaves nor is proposed (SC-030), `cortex import`
// leaves it out and names it by file and line, never printing it, and a question that holds it is not noted (SC-033).

const KEY_SHAPES: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, 'clave privada'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[\w-]{30,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})/, 'clave de acceso'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i, 'contraseña en una dirección'],
];
// "Contraseña: x" is taken whatever x is; "clave: x" and the like only when x is one word or has a digit,
// since "idea clave: ..." is ordinary writing.
const LABELLED = /(contraseña|contrasena|password|passwd|\bpwd\b)[^:=|\n]{0,30}[:=|][\s*`"'|]*[^\s*`"'|]{3}/i;
const AMBIGUOUS = /(?:\bclave|\btoken|secret|api[_ -]?key|\bpin\b|\bpass\b|\bcvv\b)[^:=|\n]{0,30}[:=|][\s*`"'|]*([^\s*`"'|]{3,})(.*)/i;
const SPOKEN = /(?:contraseña|contrasena|password|\bclave|\bpin\b)[^.:\n]{0,40}?\s(?:es|is|será)[\s*`"']+([^\s*`"']{4,})/i;

export function secretIn(line: string): string | undefined {
  for (const [shape, kind] of KEY_SHAPES) if (shape.test(line)) return kind;
  if (LABELLED.test(line)) return 'contraseña';
  const vague = AMBIGUOUS.exec(line);
  if (vague && (/\d/.test(vague[1]) || /^[\s*`"'|.]*$/.test(vague[2]))) return 'clave';
  const said = SPOKEN.exec(line);
  return said && /[\d!@#$%^&*+=]/.test(said[1]) ? 'contraseña' : undefined;
}

// The lines of a text, counted from 0, that hold one. A private key goes whole, to its last line or to the end of the text.
export function secretLines(lines: string[]): Set<number> {
  const found = new Set<number>();
  let inKey = false;
  lines.forEach((line, i) => {
    if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) inKey = true;
    if (inKey || secretIn(line) !== undefined) found.add(i);
    if (/-----END [A-Z0-9 ]*PRIVATE KEY-----/.test(line)) inKey = false;
  });
  return found;
}

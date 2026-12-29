// How to recover. The export first: a copy of the file does not know what was withdrawn after it was made.
export const RECOVER = 'run restore with the latest export. Put a copy of the database file back only if nothing was ' +
  'saved or withdrawn after it was made';

// What an error of SQLite means to whoever has to act on it, by its primary code. Anything else has no detail.
const BUSY = 'DATABASE_BUSY: another process is using the database file. Nothing is wrong with it. Wait a moment ' +
  'and run the command again';
const DAMAGED = 'DATABASE_DAMAGED: the database file is incomplete, damaged or not a database. Running the command ' +
  'again does not help. Check that the path is the right one. If it is, keep the file apart under another name and ' +
  RECOVER;
const SQLITE_DETAILS = new Map([[5, BUSY], [6, BUSY], [11, DAMAGED], [26, DAMAGED]]);

// Some damage SQLite reports with the code of any wrong statement (1), and only the message tells it. These are
// the messages that speak of what the file holds, and that no query gives for being wrong:
const FILE_FAULTS = [
  // A stored receipt that is no longer JSON. The only other JSON read is what the program itself writes.
  /^malformed JSON$/,
  // A header with a file format that this SQLite does not know.
  /^unsupported file format$/,
  // A text index: its format, or its declaration as stored in the file.
  /^invalid fts5 file format\b/,
  /^no such (module|tokenizer): /,
  /^error in tokenizer constructor$/,
  /^unrecognized (column )?option: /,
  /^parse error in /,
  /^(malformed|multiple) \w+=\.\.\. directives?$/,
  /^contentless_delete=1 (requires|is incompatible with) /,
  /^vtable constructor failed: (fts|rel)_ns_\d+$/,
  /^cannot DELETE from contentless fts5 table: fts_ns_\d+$/,
];

function sqliteDetail(error: unknown): string | undefined {
  const {errcode, message} = (error ?? {}) as {errcode?: unknown; message?: unknown};
  if (errcode === 1 && FILE_FAULTS.some(fault => fault.test(String(message)))) return DAMAGED;
  // The extended codes of SQLite keep the primary one in their low byte.
  return typeof errcode === 'number' ? SQLITE_DETAILS.get(errcode & 0xff) : undefined;
}

export class CortexError extends Error {
  readonly code: string;
  // Optional human-readable explanation. Only failures that the operator can fix carry one; it never
  // contains caller data. An UNAVAILABLE caused by a busy or damaged database gets its own (SC-006 A3).
  readonly detail?: string;
  // The raw error this one stands in for. Never printed unless the operator opts in
  // with CORTEX_DIAGNOSE=1 (see src/cli.ts).
  constructor(code: string, detail?: string, cause?: unknown) {
    super(code, cause === undefined ? undefined : {cause});
    this.code = code;
    this.detail = detail ?? (code === 'UNAVAILABLE' ? sqliteDetail(cause) : undefined);
  }
}

// The error to throw for one met while using the database: a busy or a damaged file is said as such, and any
// other error is left as it came.
export function databaseError(error: unknown): unknown {
  return !(error instanceof CortexError) && sqliteDetail(error) !== undefined ?
    new CortexError('UNAVAILABLE', undefined, error) : error;
}

// Makes every method of an object throw what `databaseError` gives, so that a busy or damaged file met after the
// open is said as one met by it, whichever method meets it.
export function saying<T extends object>(methods: T): T {
  for (const [name, property] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
    const run: unknown = property.value;
    if (typeof run !== 'function' || name === 'constructor') continue;
    Object.defineProperty(methods, name, {...property, value(this: unknown, ...args: unknown[]) {
      try { return run.apply(this, args); } catch (error) { throw databaseError(error); }
    }});
  }
  return methods;
}

// SC-014: a text that was withdrawn is about to be stored again. It names record identifiers, never text.
export class WithdrawnBefore extends CortexError {
  readonly recordIds: string[];
  constructor(recordIds: string[], detail: string) {
    super('WITHDRAWN_BEFORE', detail);
    this.recordIds = recordIds;
  }
}

// SC-008 annex A3: a note differs from the text only in spaces, capitals or accents, and the person decides.
export class SimilarExists extends CortexError {
  readonly recordIds: string[];
  constructor(recordIds: string[], detail: string) {
    super('SIMILAR_EXISTS', detail);
    this.recordIds = recordIds;
  }
}

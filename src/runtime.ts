// Startup check for the runtime Cortex needs (ADR-003, amendment of 2026-12-08).
//
// The store depends on FTS5 inside the SQLite that ships with node:sqlite, with the
// trigram tokenizer. Node.js builds before 22.16.0 compile SQLite without FTS5, and a
// third-party build can omit it too. Instead of failing later with "no such module: fts5"
// in the middle of a command, the store checks once, on a throwaway in-memory database,
// before it touches the caller's file. Nothing is written outside memory.
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';

export const REQUIRED_NODE = '22.16.0';

type Open = () => DatabaseSync;

// Returns a human-readable problem, or undefined when the runtime can build and query the
// FTS5 index the store uses.
export function fts5Problem(open: Open = () => new DatabaseSync(':memory:'), nodeVersion = process.version): string | undefined {
  let db: DatabaseSync | undefined;
  try {
    db = open();
    db.exec("CREATE VIRTUAL TABLE cortex_runtime_probe USING fts5(body, tokenize='trigram case_sensitive 0')");
    db.prepare('INSERT INTO cortex_runtime_probe(rowid, body) VALUES (1, ?)').run('synthetic probe');
    const hit = db.prepare('SELECT rowid FROM cortex_runtime_probe WHERE cortex_runtime_probe MATCH ?').get('"thetic"');
    if (hit?.rowid !== 1) return explain(nodeVersion, 'an FTS5 trigram query returned the wrong result');
    return undefined;
  } catch (error) {
    return explain(nodeVersion, error instanceof Error ? error.message : 'unknown error');
  } finally {
    try { db?.close(); } catch { /* the probe database is in memory; nothing to recover */ }
  }
}

function explain(nodeVersion: string, cause: string): string {
  return `The SQLite in Node.js ${nodeVersion} cannot run FTS5 (${cause}). ` +
    `Cortex needs an official Node.js build >= ${REQUIRED_NODE} (see docs/adr/ADR-003-sqlite-fts5-store.md). ` +
    'Update Node.js and run it again; no database was opened.';
}

// Set in the environment of a model program while Cortex calls it (SC-022). Whatever that program starts inherits it.
export const MODEL_CALL_ENV = 'CORTEX_MODEL_CALL';

// The model Cortex is asking cannot use Cortex: no command and no MCP server works from inside a call.
export function refuseInsideModelCall() {
  if (process.env[MODEL_CALL_ENV] === undefined) return;
  throw new CortexError('INSIDE_MODEL_CALL', 'this process was started by the model that Cortex is calling. Nothing was done');
}

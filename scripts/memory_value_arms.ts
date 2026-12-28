// The three arms: what each one can see, built from one task set.

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.ts';
import type { Arm } from './memory_value_score.ts';
import { liveNotes, type TaskSet } from './memory_value_tasks.ts';

export type ServerSpec = {command: string; args: string[]; tools: string[]; env?: Record<string, string>} | null;
export const SERVER_NAME = 'memoria';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const node = (script: string, ...args: string[]) =>
  ['--disable-warning=ExperimentalWarning', '--experimental-strip-types', script, ...args];

// Writes both memories under `dir`, which must not hold an earlier one.
export function buildArms(set: TaskSet, dir: string): Record<Arm, ServerSpec> {
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const scope = {principal: 'experiment', namespace: 'memory-value'};
  const scopePath = join(dir, 'scope.json');
  const database = join(dir, 'cortex.sqlite');
  const notesPath = join(dir, 'notes.json');
  writeFileSync(scopePath, JSON.stringify(scope), {flag: 'wx'});
  writeFileSync(notesPath, JSON.stringify(liveNotes(set)), {flag: 'wx'});

  // The withdrawal mirror goes beside the experiment, never to the state directory of the user.
  const state = join(dir, 'state');
  const before = process.env.CORTEX_STATE_DIR;
  process.env.CORTEX_STATE_DIR = state;
  try {
    const store = new Store(database);
    try {
      const ids = new Map<string, string>();
      for (const note of set.notes) {
        const made = store.execute(scope, 'observe', {source_ref: note.ref, observed_at: note.observedAt,
          text: note.text, idempotency_key: note.ref}) as {record_id: string};
        ids.set(note.ref, made.record_id);
      }
      for (const ref of set.withdrawn) {
        store.execute(scope, 'revoke', {record_id: ids.get(ref), expected_version: 1,
          reason: 'withdrawn in the experiment', idempotency_key: `revoke-${ref}`});
      }
    } finally {
      store.close();
    }
  } finally {
    if (before === undefined) delete process.env.CORTEX_STATE_DIR;
    else process.env.CORTEX_STATE_DIR = before;
  }

  return {
    sin_memoria: null,
    busqueda_exacta: {command: process.execPath, args: node(here('./memory_value_exact_search_mcp.ts'), notesPath), tools: ['notes_search']},
    cortex: {command: process.execPath, args: node(here('../src/mcp.ts'), scopePath, database),
      tools: ['cortex_status', 'cortex_search', 'cortex_get'], env: {CORTEX_STATE_DIR: state}},
  };
}

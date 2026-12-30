// A thing with a name in a memory, with a note that is not about it: something in each of its tables. Invented data only.
import { randomUUID } from 'node:crypto';
import type { Store } from '../../src/store.ts';
import { scope } from './sc014.ts';

export function named(store: Store, record_id: string): string {
  const id = store.acceptProposal(scope, randomUUID(), {operation: 'entity', action: 'create', name: 'el molino inventado', class: 'sitio'}, () => {}).record_id;
  store.editName(scope, {op: 'exclude', entity_id: id, record_id});
  return id;
}

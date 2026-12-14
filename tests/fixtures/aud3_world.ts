// Shared helpers of the external audit round 3 (2026-12-14) regressions. Synthetic data only.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
import { Store } from '../../src/store.ts';
import { OBSERVED_AT, scope, SOURCES, STATEMENT, type SourceKey } from './sc007_a1_scene.ts';

export type Dict = Record<string, any>;
export { OBSERVED_AT, scope, SOURCES, STATEMENT };

const dirs: string[] = [];
after(() => { for (const dir of dirs) rmSync(dir, {recursive: true, force: true}); });
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cortex-aud3-'));
  dirs.push(dir);
  return dir;
}
export function dbPath(): string {
  return join(tempDir(), 'aud3.db');
}

let counter = 0;
export const key = () => 'aud3-' + (++counter);

export class World {
  store: Store;
  readonly path: string;
  readonly ids = {} as Record<SourceKey, string>;
  constructor(path = dbPath(), options?: Dict) {
    this.path = path;
    this.store = new Store(path, false, undefined, undefined, options as never);
  }
  run(op: string, input: Dict = {}): Dict {
    return this.store.execute(scope, op as never, input) as Dict;
  }
  text(text: string, ref = 'fixture:text'): string {
    return this.run('observe', {idempotency_key: key(), source_ref: ref, observed_at: OBSERVED_AT, text}).record_id;
  }
  observe(...names: SourceKey[]) {
    for (const name of names) this.ids[name] = this.text(SOURCES[name].text, 'fixture:' + name);
  }
  ref(name: SourceKey, extra: Dict = {}) {
    return {record_id: this.ids[name], ...(SOURCES[name].group ? {group: SOURCES[name].group} : {}), ...extra};
  }
  view(claim_id: string, view = 'status'): Dict {
    return this.run('claim_view', {claim_id, view});
  }
  withdraw(reason: string, target: Dict): Dict {
    return this.run('withdraw', {idempotency_key: key(), reason_record_id: reason, ...target});
  }
  reopen(options?: Dict, readOnly = false) {
    try { this.store.close(); } catch { /* already closed */ }
    this.store = new Store(this.path, readOnly, undefined, undefined, options as never);
  }
}

export function world(t: {after: (fn: () => void) => void}, path?: string, options?: Dict) {
  const w = new World(path, options);
  t.after(() => { try { w.store.close(); } catch { /* already closed */ } });
  return w;
}

export const stop = () => { throw new Error('stop'); };

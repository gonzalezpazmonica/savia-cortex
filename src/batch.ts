// SC-010: `cortex batch`, one JSON object of observations and retirements applied in one transaction.
// Shapes and input limits are checked before the database is opened; the items are then applied with
// the same steps, payload hashes and receipts as `observe` and `revoke` (src/store.ts).
import { CortexError, WithdrawnBefore } from './errors.ts';
import type { ReasonCode } from './history.ts';
import { OBSERVE_KEYS, reasonCode, type Target, targetsFrom } from './schema.ts';
import { object, observeFields, revokeFields, type Store } from './store.ts';

export const MAX_BATCH_ITEMS = 500;
// Records one batch withdraws, derived ones included.
export const MAX_BATCH_WITHDRAWN = 1000;

type List = 'observe' | 'retire';
type Scope = Parameters<Store['inBatch']>[0];
// SC-008 annex A5: a note that replaces others, which stay as its history. One that only retires them erases them.
export type Replacing = {targets: Target[]; reason_code?: ReasonCode};
export type BatchNote = ReturnType<typeof observeFields> & {replacing?: Replacing};
export type Batch = {observe: BatchNote[]; retire: ReturnType<typeof revokeFields>[]};

const RETIRE_KEYS = ['record_id', 'expected_version', 'reason', 'reason_code', 'idempotency_key'];

// What a failure adds to its code: the position of an item or the name of a limit. No caller data.
export class BatchError extends CortexError {
  readonly context: {item?: {list: List; index: number}; limit?: 'withdrawn_records';
    items?: Array<{list: List; index: number; record_ids: string[]}>};
  constructor(code: string, context: BatchError['context'], detail?: string) {
    super(code, detail);
    this.context = context;
  }
}

function at<T>(list: List, index: number, step: () => T): T {
  try {
    return step();
  } catch (error) {
    // UNAVAILABLE is about the store, not about the item that happened to meet it.
    if (!(error instanceof CortexError) || error.code === 'UNAVAILABLE') throw error;
    throw new BatchError(error.code, {item: {list, index}}, error.detail);
  }
}

function closed(value: unknown, keys: string[]) {
  const data = object(value);
  if (Object.keys(data).some(key => !keys.includes(key))) throw new CortexError('INVALID_INPUT');
  return data;
}

export function parseBatch(input: unknown): Batch {
  const data = closed(input, ['schema_version', 'observe', 'retire']);
  const {observe = [], retire = []} = data;
  if (data.schema_version !== 1 || !Array.isArray(observe) || !Array.isArray(retire) ||
      observe.length + retire.length === 0) throw new CortexError('INVALID_INPUT');
  if (observe.length + retire.length > MAX_BATCH_ITEMS) throw new CortexError('LIMIT_EXCEEDED');
  // A repeated key within a list, or a record that leaves twice, fails at its second occurrence.
  const once = (seen: Set<string>, value: string) => {
    if (seen.has(value)) throw new CortexError('INVALID_INPUT');
    seen.add(value);
  };
  const observed = new Set<string>();
  const retired = new Set<string>();
  const records = new Set<string>();
  return {
    observe: observe.map((value, index) => at('observe', index, () => {
      const {replaces, reason_code, ...note} = closed(value, [...OBSERVE_KEYS, 'replaces', 'reason_code']);
      const item = observeFields(note);
      once(observed, item.idempotency_key);
      if (replaces === undefined) {
        if (reason_code !== undefined) throw new CortexError('INVALID_INPUT');
        return item;
      }
      const targets = targetsFrom(replaces);
      for (const target of targets) once(records, target.record_id);
      const code = reasonCode({reason_code});
      return {...item, replacing: {targets, ...(code !== undefined && {reason_code: code})}};
    })),
    retire: retire.map((value, index) => at('retire', index, () => {
      const item = revokeFields(closed(value, RETIRE_KEYS));
      once(retired, item.idempotency_key);
      once(records, item.record_id);
      return item;
    })),
  };
}

// `after` writes what goes in the same transaction as the items; `observed` are the notes of `observe`, in order.
export function runBatch(store: Store, scope: Scope, batch: Batch,
  after?: (steps: Parameters<Parameters<Store['inBatch']>[1]>[0], observed: string[]) => void) {
  const replaces = batch.observe.some(item => item.replacing !== undefined);
  const reply = store.inBatch(scope, steps => {
    // SC-014: every item that holds a withdrawn text is named, then the batch fails as a whole.
    const stopped: NonNullable<BatchError['context']['items']> = [];
    let refusal: string | undefined;
    const observe = batch.observe.map((item, index) => at('observe', index, () => {
      try {
        return steps.observe(item);
      } catch (error) {
        if (!(error instanceof WithdrawnBefore)) throw error;
        stopped.push({list: 'observe', index, record_ids: error.recordIds});
        refusal = error.detail;
        return undefined;
      }
    }));
    const stop = () => {
      const {notes, detail} = steps.repeating();
      const items = [...stopped, ...notes.map(({record_id, withdrawn}) => ({list: 'observe' as const,
        index: observe.findIndex(done => done?.receipt.record_id === record_id), record_ids: withdrawn}))].sort((a, b) => a.index - b.index);
      if (items.length > 0) throw new BatchError('WITHDRAWN_BEFORE', {items}, refusal ?? detail);
    };
    if (stopped.length > 0) stop();
    const retire = batch.retire.map((item, index) => at('retire', index, () => steps.retire(item)));
    // Derived records go once, after all items. A batch that only replays retirements erases nothing.
    if (retire.some(done => !done.replayed) || observe.some((done, index) => !done!.replayed && batch.observe[index].replacing)) {
      // Before any derived record is erased and before the ledger append.
      if (steps.withdrawnCount() > MAX_BATCH_WITHDRAWN) {
        throw new BatchError('LIMIT_EXCEEDED', {limit: 'withdrawn_records'});
      }
      // What derived from them leaves for the same reason when they all share one.
      const codes = new Set([...batch.retire.map(item => item.reason_code ?? 'other'),
        ...batch.observe.flatMap(item => item.replacing ? [item.replacing.reason_code ?? 'other' as const] : [])]);
      steps.settle(codes.size === 1 ? [...codes][0] : 'other');
      // What it writes in place of others does not say what it has just withdrawn.
      stop();
    }
    // `replayed` and `state` describe this call; the rest is the stored receipt.
    const stored = observe.map(done => done!);
    const hidden = steps.hidden([...stored, ...retire].map(done => done.receipt.record_id));
    const shown = ({receipt, replayed}: typeof retire[number]) => ({record_id: receipt.record_id,
      version: receipt.version, receipt: receipt.receipt, replayed,
      state: hidden.has(receipt.record_id) ? 'withdrawn' : 'active'});
    after?.(steps, stored.map(done => done.receipt.record_id));
    return {observe: stored.map(shown), retire: retire.map(shown),
      ...(retire.length > 0 && !replaces && {watermark: steps.watermark()})};
  });
  if (!replaces) return reply;
  // The ledger gets the notes that were replaced after the commit, and the code counts them. The batch stands either way.
  try {
    return {...reply, watermark: store.watermark(scope.namespace)};
  } catch (error) {
    if (!(error instanceof CortexError)) throw error;
    return {...reply, watermark_problem: error.detail ?? error.code};
  }
}

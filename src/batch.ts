// SC-010: `cortex batch`, one JSON object of observations and retirements applied in one transaction.
// Shapes and input limits are checked before the database is opened; the items are then applied with
// the same steps, payload hashes and receipts as `observe` and `revoke` (src/store.ts).
import { CortexError, WithdrawnBefore } from './errors.ts';
import { object, observeFields, revokeFields, type Store } from './store.ts';

export const MAX_BATCH_ITEMS = 500;
// Records one batch withdraws, derived ones included.
export const MAX_BATCH_WITHDRAWN = 1000;

type List = 'observe' | 'retire';
type Scope = Parameters<Store['inBatch']>[0];
export type Batch = {observe: ReturnType<typeof observeFields>[]; retire: ReturnType<typeof revokeFields>[]};

const OBSERVE_KEYS = ['source_ref', 'observed_at', 'text', 'idempotency_key', 'despite_withdrawal'];
const RETIRE_KEYS = ['record_id', 'expected_version', 'reason', 'idempotency_key'];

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
  // A repeated key within a list, or a record retired twice, fails at its second occurrence.
  const once = (seen: Set<string>, value: string) => {
    if (seen.has(value)) throw new CortexError('INVALID_INPUT');
    seen.add(value);
  };
  const observed = new Set<string>();
  const retired = new Set<string>();
  const records = new Set<string>();
  return {
    observe: observe.map((value, index) => at('observe', index, () => {
      const item = observeFields(closed(value, OBSERVE_KEYS));
      once(observed, item.idempotency_key);
      return item;
    })),
    retire: retire.map((value, index) => at('retire', index, () => {
      const item = revokeFields(closed(value, RETIRE_KEYS));
      once(retired, item.idempotency_key);
      once(records, item.record_id);
      return item;
    })),
  };
}

export function runBatch(store: Store, scope: Scope, batch: Batch) {
  return store.inBatch(scope, steps => {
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
    if (stopped.length > 0) throw new BatchError('WITHDRAWN_BEFORE', {items: stopped}, refusal);
    const retire = batch.retire.map((item, index) => at('retire', index, () => steps.retire(item)));
    // Derived records go once, after all items. A batch that only replays retirements erases nothing.
    if (retire.some(done => !done.replayed)) {
      // Before any derived record is erased and before the ledger append.
      if (steps.withdrawnCount() > MAX_BATCH_WITHDRAWN) {
        throw new BatchError('LIMIT_EXCEEDED', {limit: 'withdrawn_records'});
      }
      steps.settle();
    }
    // `replayed` and `state` describe this call; the rest is the stored receipt.
    const stored = observe.map(done => done!);
    const hidden = steps.hidden([...stored, ...retire].map(done => done.receipt.record_id));
    const shown = ({receipt, replayed}: typeof retire[number]) => ({record_id: receipt.record_id,
      version: receipt.version, receipt: receipt.receipt, replayed,
      state: hidden.has(receipt.record_id) ? 'withdrawn' : 'active'});
    return {observe: stored.map(shown), retire: retire.map(shown),
      ...(retire.length > 0 && {watermark: steps.watermark()})};
  });
}

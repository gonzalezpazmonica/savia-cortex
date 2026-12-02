import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CortexError, Store, scopeFrom } from '../src/store.ts';

// Boundary tests for the input validators in src/store.ts, exercised only
// through the public surface: Store.execute and scopeFrom.

const scope = {principal: 'fixture', namespace: 'one'};

function open(t: {after: (fn: () => void) => void}) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  return store;
}

function rejects(apply: () => unknown, code: string, label?: string) {
  assert.throws(apply, error => error instanceof CortexError && error.code === code, label);
}

// Exactly `bytes` UTF-8 bytes, ending in a 2-byte character, so the string
// has one UTF-16 unit fewer than its byte length.
function atLimit(bytes: number) {
  return 'a'.repeat(bytes - 2) + 'é';
}

// One byte over `bytes`, yet only `bytes` UTF-16 units long: a check that
// counted characters instead of bytes would accept it.
function overLimit(bytes: number) {
  return 'a'.repeat(bytes - 1) + 'é';
}

// Values bounded() rejects whatever the limit.
const malformed: [string, unknown][] = [
  ['empty', ''],
  ['spaces only', '   '],
  ['whitespace only', '\t\n '],
  ['NUL', 'a\0b'],
  ['lone high surrogate', 'a\ud800'],
  ['lone low surrogate', '\udc00a'],
  ['number', 1],
  ['null', null],
  ['undefined', undefined],
  ['array', ['a']],
  ['object', {}],
];

let sequence = 0;
function observation(overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return {source_ref: 'fixture:bounds', observed_at: '2026-11-28T12:00:00Z',
    text: 'bounds fixture', idempotency_key: 'observe-' + sequence, ...overrides};
}

function withdrawal(record_id: string, overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return {record_id, expected_version: 1, reason: 'bounds fixture',
    idempotency_key: 'revoke-' + sequence, ...overrides};
}

test('bounded(): observe fields accept exactly their byte limit and reject one byte more', t => {
  const store = open(t);
  for (const [field, limit] of [['source_ref', 1024], ['text', 65536], ['idempotency_key', 256]] as const) {
    assert.equal(Buffer.byteLength(atLimit(limit), 'utf8'), limit);
    assert.equal(overLimit(limit).length, limit);
    const accepted = store.execute(scope, 'observe', observation({[field]: atLimit(limit)}));
    assert.equal(accepted.version, 1, field);
    rejects(() => store.execute(scope, 'observe', observation({[field]: overLimit(limit)})),
      'INVALID_INPUT', field + ' over limit');
    for (const [label, value] of malformed) {
      rejects(() => store.execute(scope, 'observe', observation({[field]: value})),
        'INVALID_INPUT', field + ' ' + label);
    }
  }
  const records = store.execute(scope, 'export', {}).records;
  assert.equal(records.length, 3);
  assert.ok(records.some(record => record.source_ref === atLimit(1024)));
  assert.ok(records.some(record => record.text === atLimit(65536)));
});

test('bounded(): a 4-byte character counts as four bytes, not two UTF-16 units', t => {
  const store = open(t);
  const emoji = '\u{1F600}';
  assert.equal(emoji.length, 2);
  const fits = 'a'.repeat(252) + emoji;
  const over = 'a'.repeat(253) + emoji;
  assert.equal(Buffer.byteLength(fits, 'utf8'), 256);
  assert.equal(over.length, 255);
  assert.equal(store.execute(scope, 'observe', observation({idempotency_key: fits})).version, 1);
  rejects(() => store.execute(scope, 'observe', observation({idempotency_key: over})), 'INVALID_INPUT');
});

test('bounded(): search query accepts 1024 bytes and rejects 1025', t => {
  const store = open(t);
  store.execute(scope, 'observe', observation({text: 'x' + atLimit(1024) + 'x'}));
  const hits = store.execute(scope, 'search', {query: atLimit(1024), limit: 1}).hits;
  assert.equal(hits.length, 1);
  rejects(() => store.execute(scope, 'search', {query: overLimit(1024), limit: 1}), 'INVALID_INPUT');
  for (const [label, value] of malformed) {
    rejects(() => store.execute(scope, 'search', {query: value, limit: 1}), 'INVALID_INPUT', 'query ' + label);
  }
});

test('bounded(): revoke reason and idempotency key accept their limit and reject one byte more', t => {
  const store = open(t);
  for (const [field, limit] of [['reason', 1024], ['idempotency_key', 256]] as const) {
    const {record_id} = store.execute(scope, 'observe', observation());
    rejects(() => store.execute(scope, 'revoke', withdrawal(record_id, {[field]: overLimit(limit)})),
      'INVALID_INPUT', field + ' over limit');
    for (const [label, value] of malformed) {
      rejects(() => store.execute(scope, 'revoke', withdrawal(record_id, {[field]: value})),
        'INVALID_INPUT', field + ' ' + label);
    }
    const revoked = store.execute(scope, 'revoke', withdrawal(record_id, {[field]: atLimit(limit)}));
    assert.equal(revoked.version, 2, field);
  }
});

test('bounded(): scopeFrom bounds principal and namespace at 128 bytes', t => {
  for (const field of ['principal', 'namespace']) {
    const base = {principal: 'fixture', namespace: 'one'};
    assert.deepEqual(scopeFrom({...base, [field]: atLimit(128)}), {...base, [field]: atLimit(128)});
    rejects(() => scopeFrom({...base, [field]: overLimit(128)}), 'INVALID_INPUT', field + ' over limit');
    for (const [label, value] of malformed) {
      rejects(() => scopeFrom({...base, [field]: value}), 'INVALID_INPUT', field + ' ' + label);
    }
  }
  const store = open(t);
  const wide = scopeFrom({principal: atLimit(128), namespace: atLimit(128)});
  store.execute(wide, 'observe', observation());
  assert.equal(store.execute(wide, 'export', {}).namespace, atLimit(128));
});

test('timestamp(): accepts 0-3 fraction digits and stores the canonical .mmmZ form', t => {
  const accepted: [string, string][] = [
    ['2026-11-28T12:00:00Z', '2026-11-28T12:00:00.000Z'],
    ['2026-11-28T12:00:00.5Z', '2026-11-28T12:00:00.500Z'],
    ['2026-11-28T12:00:00.05Z', '2026-11-28T12:00:00.050Z'],
    ['2026-11-28T12:00:00.123Z', '2026-11-28T12:00:00.123Z'],
    ['2024-02-29T00:00:00Z', '2024-02-29T00:00:00.000Z'],
    ['2000-02-29T23:59:59.999Z', '2000-02-29T23:59:59.999Z'],
  ];
  for (const [input, canonical] of accepted) {
    const store = new Store(':memory:');
    try {
      store.execute(scope, 'observe', observation({observed_at: input}));
      assert.equal(store.execute(scope, 'export', {}).records[0].observed_at, canonical, input);
    } finally {
      store.close();
    }
  }
});

test('timestamp(): rejects impossible dates, other zones and oversized values', t => {
  const store = open(t);
  const rejected = [
    '2025-02-29T00:00:00Z',
    '1900-02-29T00:00:00Z',
    '2026-04-31T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '2026-00-10T00:00:00Z',
    '2026-11-28T24:00:00Z',
    '2026-11-28T23:60:00Z',
    '2026-11-28T23:59:60Z',
    '2026-11-28T12:00:00.1234Z',
    '2026-11-28T12:00:00.Z',
    '2026-11-28T12:00:00+00:00',
    '2026-11-28T13:00:00+01:00',
    '2026-11-28T12:00:00z',
    '2026-11-28T12:00:00',
    '2026-11-28 12:00:00Z',
    ' 2026-11-28T12:00:00Z',
    '2026-11-28T12:00:00Z ',
    '2026-11-28T12:00:00.' + '0'.repeat(12) + 'Z',
    ...malformed.map(([, value]) => value),
  ];
  assert.ok(Buffer.byteLength(String(rejected[17]), 'utf8') > 32);
  for (const value of rejected) {
    rejects(() => store.execute(scope, 'observe', observation({observed_at: value})),
      'INVALID_INPUT', String(value));
  }
  assert.equal(store.execute(scope, 'export', {}).records.length, 0);
});

test('integer(): search limit is 1-50 and expected_version must be a safe integer', t => {
  const store = open(t);
  for (let i = 0; i < 51; i++) store.execute(scope, 'observe', observation({text: 'paged fixture'}));
  const one = store.execute(scope, 'search', {query: 'paged', limit: 1});
  assert.equal(one.hits.length, 1);
  assert.equal(one.truncated, true);
  const fifty = store.execute(scope, 'search', {query: 'paged', limit: 50});
  assert.equal(fifty.hits.length, 50);
  assert.equal(fifty.truncated, true);
  for (const limit of [0, 51, -1, 1.5, Number.NaN, Infinity, '1', null, undefined]) {
    rejects(() => store.execute(scope, 'search', {query: 'paged', limit}), 'INVALID_INPUT', String(limit));
  }

  const {record_id} = store.execute(scope, 'observe', observation());
  for (const expected_version of [0, -1, 1.5, Number.NaN, '1', null, Number.MAX_SAFE_INTEGER + 1]) {
    rejects(() => store.execute(scope, 'revoke', withdrawal(record_id, {expected_version})),
      'INVALID_INPUT', String(expected_version));
  }
  rejects(() => store.execute(scope, 'revoke', withdrawal(record_id, {expected_version: Number.MAX_SAFE_INTEGER})),
    'STALE_VERSION');
});

test('object(): non-object input is INVALID_INPUT and a foreign namespace is UNAUTHORIZED first', t => {
  const store = open(t);
  for (const input of [null, undefined, [], [{}], 5, 'export', true]) {
    for (const command of ['export', 'search', 'observe'] as const) {
      rejects(() => store.execute(scope, command, input), 'INVALID_INPUT', command + ' ' + JSON.stringify(input));
    }
  }
  for (const input of [null, [], 5, 'fixture']) {
    rejects(() => scopeFrom(input), 'INVALID_INPUT', JSON.stringify(input));
  }

  // Every other field is invalid: the namespace check must still win.
  for (const namespace of ['two', null, '', 1]) {
    rejects(() => store.execute(scope, 'observe', {namespace, source_ref: '', observed_at: 'x', text: 1}),
      'UNAUTHORIZED', 'observe ' + String(namespace));
    rejects(() => store.execute(scope, 'search', {namespace, query: '', limit: 0}),
      'UNAUTHORIZED', 'search ' + String(namespace));
    rejects(() => store.execute(scope, 'revoke', {namespace, expected_version: 1.5}),
      'UNAUTHORIZED', 'revoke ' + String(namespace));
    rejects(() => store.execute(scope, 'export', {namespace}), 'UNAUTHORIZED', 'export ' + String(namespace));
  }
  assert.equal(store.execute(scope, 'export', {}).records.length, 0);
  assert.equal(store.execute(scope, 'observe', observation({namespace: 'one'})).version, 1);
  rejects(() => store.execute(scope, 'search', {namespace: 'one', query: '', limit: 1}), 'INVALID_INPUT');
});

import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import * as claims from '../src/claims.ts';

// Unit tests of src/claims.ts added by the external audit of 2026-12-14.

test('P1-2: schemaProblem tells an old base, a complete one and an incomplete one apart', () => {
  const db = new DatabaseSync(':memory:');
  // No claim tables, never upgraded: an old base, fine.
  assert.equal(claims.schemaProblem(db), undefined);
  db.exec(claims.SCHEMA);
  db.exec(`PRAGMA user_version = ${claims.SCHEMA_VERSION}`);
  assert.equal(claims.schemaProblem(db), undefined);
  db.exec('DROP TABLE withdrawal_sources');
  assert.match(String(claims.schemaProblem(db)), /incomplete/);
  db.exec('DROP TABLE claims; DROP TABLE claim_refs; DROP TABLE statement_sources; DROP TABLE withdrawals');
  assert.match(String(claims.schemaProblem(db)), /missing/);
  db.exec('PRAGMA user_version = 0');
  assert.equal(claims.schemaProblem(db), undefined);
  db.close();
});

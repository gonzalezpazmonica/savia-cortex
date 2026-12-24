// SC-012: pairing codes, paired phones and who decided what, in an owner-only file of its own inside
// the phone directory. It is not the memory and holds no text of any proposal. SQLite gives the
// server and the commands typed on the computer one consistent view.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CortexError } from './errors.ts';

const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const MINUTE = 60_000, DAY = 86_400_000;
const CODE_LIFE = 5 * MINUTE;
const PENDING_LIFE = 10 * MINUTE;
const DEVICE_LIFE = 90 * DAY;
const WRONG_CODES = 5, WRONG_WINDOW = 5 * MINUTE, BLOCK = MINUTE;
const MAX_DEVICES = 5;
const MAX_DECISIONS = 1000;
const FILE = 'phone.sqlite';

export type DeviceState = 'pending' | 'active' | 'revoked' | 'expired';
export type Device = {id: string; name: string; public_key: string; fingerprint: string; state: DeviceState;
  created_at: number; expires_at: number};
export type Decision = {proposal_id: string; payload_hash: string; action: string; channel: string;
  device_id: string; device_name: string; at: number; signature: string; outcome: string};

export const normalizeCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();
export const fingerprintOf = (publicKey: string) => createHash('sha256').update(Buffer.from(publicKey, 'base64'))
  .digest('hex').slice(0, 12).toUpperCase().match(/.{4}/g)!.join(' ');
const hashOf = (code: string) => createHash('sha256').update(code).digest('hex');

// A directory or file of the phone must belong to the person running this and to nobody else.
export function requireOwnerOnly(path: string, what: string) {
  const stat = lstatSync(path, {throwIfNoEntry: false});
  if (!stat) throw new CortexError('INVALID_INPUT', `${what} is missing`);
  if (stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.()) {
    throw new CortexError('INVALID_INPUT', `${what} must be readable by its owner only, and be owned by you`);
  }
  return stat;
}

export class PhoneState {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  static exists(dir: string) { return existsSync(join(dir, FILE)); }

  constructor(dir: string, options: {now?: () => number} = {}) {
    this.#now = options.now ?? Date.now;
    mkdirSync(dir, {recursive: true, mode: 0o700});
    requireOwnerOnly(dir, 'the phone directory');
    const path = join(dir, FILE);
    this.#db = new DatabaseSync(path);
    chmodSync(path, 0o600);
    this.#db.exec(`PRAGMA busy_timeout = 2000;
      CREATE TABLE IF NOT EXISTS code (hash TEXT NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS failures (at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS block (until INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, public_key TEXT NOT NULL UNIQUE,
        state TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS decisions (proposal_id TEXT NOT NULL, payload_hash TEXT NOT NULL, action TEXT NOT NULL,
        channel TEXT NOT NULL, device_id TEXT NOT NULL, device_name TEXT NOT NULL, at INTEGER NOT NULL,
        signature TEXT NOT NULL, outcome TEXT NOT NULL);`);
  }

  close() { this.#db.close(); }

  #transaction<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  // One live code at a time. Only its hash is stored.
  createCode(): string {
    const code = Array.from({length: 8}, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    this.#transaction(() => {
      this.#db.exec('DELETE FROM code');
      this.#db.prepare('INSERT INTO code VALUES (?, ?)').run(hashOf(code), this.#now() + CODE_LIFE);
    });
    return code;
  }

  // The code is spent and the phone stored in one transaction, so two phones cannot share a code.
  // A wrong code is counted, and the count is committed: that is why errors are returned, not thrown.
  pair(input: {code: string; name: string; publicKey: string}):
    {id: string} | {error: 'BAD_CODE' | 'TOO_MANY' | 'TOO_MANY_DEVICES' | 'INVALID_INPUT'} {
    return this.#transaction(() => {
      const now = this.#now();
      const block = this.#db.prepare('SELECT max(until) AS until FROM block').get() as {until: number | null};
      if (block.until !== null && now < block.until) return {error: 'TOO_MANY' as const};
      const live = this.#db.prepare('SELECT 1 FROM code WHERE hash = ? AND expires_at > ?')
        .get(hashOf(input.code), now);
      if (!live) {
        this.#db.prepare('DELETE FROM failures WHERE at <= ?').run(now - WRONG_WINDOW);
        this.#db.prepare('INSERT INTO failures VALUES (?)').run(now);
        const {count} = this.#db.prepare('SELECT count(*) AS count FROM failures').get() as {count: number};
        if (count >= WRONG_CODES) {
          this.#db.exec('DELETE FROM code; DELETE FROM failures; DELETE FROM block');
          this.#db.prepare('INSERT INTO block VALUES (?)').run(now + BLOCK);
        }
        return {error: 'BAD_CODE' as const};
      }
      if (this.devices().filter(d => d.state === 'pending' || d.state === 'active').length >= MAX_DEVICES) {
        return {error: 'TOO_MANY_DEVICES' as const};
      }
      if (this.#db.prepare('SELECT 1 FROM devices WHERE public_key = ?').get(input.publicKey)) {
        return {error: 'INVALID_INPUT' as const};
      }
      const id = randomBytes(9).toString('base64url');
      this.#db.exec('DELETE FROM code');
      this.#db.prepare('INSERT INTO devices VALUES (?, ?, ?, \'pending\', ?, ?)')
        .run(id, input.name, input.publicKey, now, now + PENDING_LIFE);
      return {id};
    });
  }

  devices(): Device[] {
    const now = this.#now();
    return this.#db.prepare('SELECT * FROM devices ORDER BY created_at, rowid').all().map((row: any) => ({
      ...row, fingerprint: fingerprintOf(row.public_key),
      state: row.state !== 'revoked' && now >= row.expires_at ? 'expired' : row.state,
    }));
  }

  device(id: string) { return this.devices().find(device => device.id === id); }

  // Something that could use the listener: a live code, or a phone that is waiting or authorized.
  usable(): boolean {
    return !!this.#db.prepare('SELECT 1 FROM code WHERE expires_at > ?').get(this.#now()) ||
      this.devices().some(device => device.state === 'pending' || device.state === 'active');
  }

  // The person types the fingerprint the phone shows: that is what makes them compare the two.
  confirm(fingerprint: string): Device {
    const wanted = fingerprint.replace(/\s/g, '').toUpperCase();
    return this.#transaction(() => {
      const device = this.devices().find(d => d.state === 'pending' && d.fingerprint.replaceAll(' ', '') === wanted);
      if (!device) throw new CortexError('NOT_FOUND', 'no phone is waiting with that fingerprint');
      const expires_at = this.#now() + DEVICE_LIFE;
      this.#db.prepare('UPDATE devices SET state = \'active\', expires_at = ? WHERE id = ?').run(expires_at, device.id);
      return {...device, state: 'active', expires_at};
    });
  }

  revoke(id: string) {
    if (this.#db.prepare('UPDATE devices SET state = \'revoked\' WHERE id = ?').run(id).changes !== 1) {
      throw new CortexError('NOT_FOUND', 'no phone has that id');
    }
  }

  record(row: Decision) {
    this.#transaction(() => {
      this.#db.prepare('INSERT INTO decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(row.proposal_id,
        row.payload_hash, row.action, row.channel, row.device_id, row.device_name, row.at, row.signature, row.outcome);
      this.#db.prepare('DELETE FROM decisions WHERE rowid <= (SELECT max(rowid) FROM decisions) - ?').run(MAX_DECISIONS);
    });
  }

  history(): Decision[] {
    return this.#db.prepare('SELECT * FROM decisions ORDER BY rowid').all().map((row: any) => ({...row}));
  }
}

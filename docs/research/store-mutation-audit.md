# Mutation audit of src/store.ts

**Date:** 2026-11-29 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the storage core. It mutated `src/store.ts` (251 lines) by hand and ran `npm test` once per mutant. The suite was the union of the tests on main and the test files of the open test-only PRs #14-#21. No new tool or dependency was used. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `src/` has no diff on this branch.

## Union under test

A detached worktree at the base commit received each PR's test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed.

| PR | Branch (`origin/agent/verification-20261129-cortex-…`) | SHA | Test file |
|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts |
| #14 | cli-surface-tests | `d18933097778329617b93117788258a0506e6c74` | cli_surface.test.ts |
| #15 | concurrent-writes-tests | `cb344f40f2a62e778ea0880f3d0c3f6b12d55462` | concurrent_writes.test.ts |
| #16 | idempotency-receipts-tests | `5e12df749d22567e02bfa3de9d67d2e8f0c0e77d` | idempotency_receipts.test.ts |
| #17 | pr-plan-tests | `480aa69f796554fda614249fcea86039b49a3d91` | pr_plan.test.ts |
| #18 | restore-bundle-tests | `b2e70caf22d852d6ef6a8c9c5eedc59089c5318a` | restore_bundle.test.ts |
| #19 | search-export-tests | `4f63819b5a3bac4e54b6e9f1f1f049471ed75864` | search_export.test.ts |
| #20 | store-input-bounds-tests | `79afbf6dac5cf48651984b0bfc0cf7aa4985c007` | store_input_bounds.test.ts |
| #21 | validate-repo-tests | `86b46c03df6fff1e34c73573cd03ae6b1f8c2aa2` | validate_repo.test.ts |

The unmutated union passes 66 of 66 tests.

## Score

| Suite | Killed | Survived | Equivalent | Score (killed / non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|
| Union before this audit | 57 | 8 | 2 | 57/65 = 87.7 % | 57/67 = 85.1 % |
| Union + `tests/store_mutation_survivors.test.ts` | 65 | 0 | 2 | 65/65 = 100 % | 65/67 = 97.0 % |

On this branch alone (main tests plus the new file, without the PR tests), the new file kills all eight survivors by itself. The mutants were rerun against the branch, and each one failed only tests in the new file.

## Mutants

Every mutant replaces one exact fragment that occurs once in `src/store.ts`. A mutant counts as killed when `npm test` exits non-zero.

| ID | Function | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | object | arrays accepted as objects | killed | store_input_bounds.test.ts: object(): non-object input is INVALID_INPUT and a foreign namespace is UNAUTHORIZED first |
| M02 | bounded | whitespace-only strings accepted | killed | store_input_bounds.test.ts: bounded(): observe fields accept exactly their byte limit and reject one byte more (+4) |
| M03 | bounded | lone surrogates accepted | killed | store_input_bounds.test.ts: bounded(): observe fields accept exactly their byte limit and reject one byte more (+4) |
| M04 | bounded | NUL bytes accepted | killed | store_input_bounds.test.ts: bounded(): observe fields accept exactly their byte limit and reject one byte more (+3) |
| M05 | bounded | byte limit off by one (> to >=) | killed | store_input_bounds.test.ts: bounded(): a 4-byte character counts as four bytes, not two UTF-16 units (+5) |
| M06 | integer | non-safe integers accepted | killed | store_input_bounds.test.ts: integer(): search limit is 1-50 and expected_version must be a safe integer |
| M07 | integer | lower bound off by one (< to <=) | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+34) |
| M08 | integer | upper bound off by one (> to >=) | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+22) |
| M09 | timestamp | regex end anchor removed | killed | store_input_bounds.test.ts: timestamp(): rejects impossible dates, other zones and oversized values |
| M10 | timestamp | calendar round-trip check removed | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+2) |
| M11 | timestamp | returns raw text, not canonical form | killed | store_input_bounds.test.ts: timestamp(): accepts 0-3 fraction digits and stores the canonical .mmmZ form |
| M12 | scopeFrom | namespace bound 128 -> 256 | killed | store_input_bounds.test.ts: bounded(): scopeFrom bounds principal and namespace at 128 bytes |
| M13 | validateRecord | record version range 1-2 -> 1-3 | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M14 | validateRecord | withdrawn/text consistency check removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M15 | validateRecord | withdrawn/withdrawn_at consistency check removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M16 | validateRecord | bundle text bound 65536 -> 65537 | **survived** → killed | store_mutation_survivors.test.ts: restore bounds record text at 65536 bytes like observe |
| M17 | transaction | BEGIN IMMEDIATE -> deferred BEGIN | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss |
| M18 | transaction | ROLLBACK on error -> COMMIT | **survived** → killed | store_mutation_survivors.test.ts: observe is atomic: a failed receipt write leaves no record |
| M19 | write | payload-hash conflict check removed | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+4) |
| M20 | write | receipt lookup ignores principal | killed | idempotency_receipts.test.ts: memory: same key with two principals of one namespace gives two effects (+1) |
| M21 | write | receipt lookup ignores operation | killed | idempotency_receipts.test.ts: memory: the operation is part of the idempotency key (+1) |
| M22 | write | replay mints a fresh receipt id | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss (+11) |
| M23 | write | receipt never persisted | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss (+12) |
| M24 | execute | foreign namespace check removed | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+2) |
| M25 | execute | UNAUTHORIZED -> INVALID_INPUT | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+2) |
| M26 | observe | idempotency payload omits text | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+2) |
| M27 | observe | text bound 65536 -> 65535 | killed | store_input_bounds.test.ts: bounded(): observe fields accept exactly their byte limit and reject one byte more (+1) |
| M28 | observe | idempotency key bound 256 -> 255 (observe) | killed | store_input_bounds.test.ts: bounded(): a 4-byte character counts as four bytes, not two UTF-16 units (+1) |
| M29 | observe | recorded_at = observed_at instead of now | **survived** → killed | store_mutation_survivors.test.ts: observe stamps recorded_at with the ingestion time, independent of observed_at |
| M30 | search | withdrawn filter removed | killed | search_export.test.ts: search excludes withdrawn records |
| M31 | search | namespace filter removed | killed | reference.test.ts: large snapshots stop at the serialization budget and leave the store usable (+5) |
| M32 | search | case folding removed | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+3) |
| M33 | search | recorded_at DESC -> ASC | killed | search_export.test.ts: search orders by recorded_at DESC and breaks ties by id ASC (+1) |
| M34 | search | tie-break id ASC -> DESC | killed | search_export.test.ts: search orders by recorded_at DESC and breaks ties by id ASC |
| M35 | search | fetch limit instead of limit+1 | killed | store_input_bounds.test.ts: integer(): search limit is 1-50 and expected_version must be a safe integer (+1) |
| M36 | search | truncated uses >= | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+2) |
| M37 | search | limit max 50 -> 51 | killed | store_input_bounds.test.ts: integer(): search limit is 1-50 and expected_version must be a safe integer |
| M38 | revoke | NOT_FOUND -> STALE_VERSION | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+2) |
| M39 | revoke | expected_version check removed | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss (+6) |
| M40 | revoke | already-revoked check removed | killed | idempotency_receipts.test.ts: memory: a failed STALE_VERSION apply leaves no receipt (+3) |
| M41 | revoke | ALREADY_REVOKED -> STALE_VERSION | killed | idempotency_receipts.test.ts: memory: a failed STALE_VERSION apply leaves no receipt (+3) |
| M42 | revoke | text not cleared on withdrawal | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+9) |
| M43 | revoke | idempotency payload omits reason | killed | idempotency_receipts.test.ts: memory: revoke replay, conflict, stale and already revoked (+1) |
| M44 | revoke | record lookup ignores namespace | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore |
| M45 | revoke | expected_version upper bound MAX_SAFE -> 2 | killed | store_input_bounds.test.ts: integer(): search limit is 1-50 and expected_version must be a safe integer |
| M46 | export | ORDER BY id -> id DESC | killed | search_export.test.ts: export accepts 4096 records and rejects 4097 with LIMIT_EXCEEDED (+1) |
| M47 | export | namespace filter removed | killed | search_export.test.ts: export of an empty namespace yields no records (+2) |
| M48 | export | row LIMIT MAX+1 -> MAX (silent truncation) | killed | search_export.test.ts: export accepts 4096 records and rejects 4097 with LIMIT_EXCEEDED |
| M49 | export | record count check removed | killed | search_export.test.ts: export accepts 4096 records and rejects 4097 with LIMIT_EXCEEDED |
| M50 | export | running byte check > -> >= | **equivalent** | — (see below) |
| M51 | export | final size check >= -> > | **survived** → killed | store_mutation_survivors.test.ts: export accepts MAX_BUNDLE_BYTES - 1 serialized bytes and rejects exactly MAX_BUNDLE_BYTES |
| M52 | export | final size check removed | **survived** → killed | store_mutation_survivors.test.ts: export accepts MAX_BUNDLE_BYTES - 1 serialized bytes and rejects exactly MAX_BUNDLE_BYTES |
| M53 | export | manifest sha omits record_hashes | killed | restore_bundle.test.ts: a bundle from another namespace is UNAUTHORIZED before restore runs (+8) |
| M54 | restore | schema_version check removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M55 | restore | bundle namespace check removed | **survived** → killed | store_mutation_survivors.test.ts: restore rejects a bundle whose namespace field is missing |
| M56 | restore | records length > -> >= | killed | restore_bundle.test.ts: exactly 4096 records is accepted at the boundary (+1) |
| M57 | restore | non-CortexError passthrough removed | **equivalent** | — (see below) |
| M58 | restore | validation error not mapped to INVALID_BUNDLE | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore (+1) |
| M59 | restore | record_hashes per-index comparison removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M60 | restore | record_hashes length check removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M61 | restore | manifest sha256 check removed | killed | restore_bundle.test.ts: malformed manifests are INVALID_BUNDLE and leave the target empty and usable |
| M62 | restore | duplicate-id check removed | killed | restore_bundle.test.ts: a rejected duplicate-id restore leaves the target usable for a valid one (+1) |
| M63 | restore | records-present check removed | killed | restore_bundle.test.ts: a rejected duplicate-id restore leaves the target usable for a valid one (+1) |
| M64 | restore | receipts-present check removed | killed | restore_bundle.test.ts: a target holding only receipts is TARGET_NOT_EMPTY and keeps its state |
| M65 | restore | inserts outside the transaction | **survived** → killed | store_mutation_survivors.test.ts: restore is atomic: a failed second insert leaves the target empty |
| M66 | constructor | busy_timeout 3000 -> 0 | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss |
| M67 | constructor | read-only schema probe removed | **survived** → killed | store_mutation_survivors.test.ts: read-only open rejects a SQLite file without the records schema |

## Equivalent mutants

- **M50** (`bytes > MAX_BUNDLE_BYTES` → `>=`). When the running sum of record serializations reaches exactly `MAX_BUNDLE_BYTES`, the final bundle contains those serializations plus separators, hashes and the envelope. It is therefore larger than the limit, and the final `>= MAX_BUNDLE_BYTES` check throws the same `LIMIT_EXCEEDED`. Export writes nothing, so failing earlier has no observable effect.
- **M57** (drop `if (!(error instanceof CortexError)) throw error;` in restore). `validateRecord` only calls `object`, `bounded`, `integer` and `timestamp`. For JSON-shaped input, all of them throw only `CortexError`. Both entry points that reach restore, the CLI and the in-process store API with parsed JSON, give JSON data. The mutant differs only for exotic in-process input such as a getter that throws, and no spec or contract defines restore behavior for that input.

## Survivors and the tests that now kill them

Every survivor had its behavior fixed by SC-006, the reference preview or the merged code, so none needed a DECISION. None revealed a defect, so there is no HALLAZGO.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M16 | SC-006 bounds input text to 64 KiB and asks for validation before storage. `validateRecord` applies the same 65536-byte bound to restored text as `observe` does. | restore bounds record text at 65536 bytes like observe |
| M18 | `transaction()` rolls back on any error, so a record never exists without its receipt (SC-006: duplicate ingestion produces one durable record). A SQLite trigger injects a failure on the receipt insert. | observe is atomic: a failed receipt write leaves no record |
| M65, M18 | SC-006: a damaged bundle leaves the target empty. Restore inserts inside one transaction. A trigger fails the second record insert. | restore is atomic: a failed second insert leaves the target empty |
| M29 | The code stamps `recorded_at` from the store clock (`new Date()`), separate from the caller's `observed_at`. Search orders on `recorded_at`. | observe stamps recorded_at with the ingestion time, independent of observed_at |
| M51, M52 | The CLI prints the bundle followed by `\n` and reads at most `MAX_BUNDLE_BYTES` from stdin (`src/cli.ts`). An export must therefore serialize to at most `MAX_BUNDLE_BYTES - 1` bytes to be restorable, which is what `>=` enforces. Record ids, timestamps and hashes have fixed lengths, so the test reaches both sizes exactly. | export accepts MAX_BUNDLE_BYTES - 1 serialized bytes and rejects exactly MAX_BUNDLE_BYTES |
| M55 | A bundle without `namespace` is malformed (SC-006: reject malformed data). Removing the field skips the foreign-namespace check in `execute`, and the manifest hash is recomputed with the caller's namespace. Only the explicit `data.namespace !== namespace` test rejects it. | restore rejects a bundle whose namespace field is missing |
| M67 | The read-only constructor (the MCP path) probes the schema and closes the handle on failure. The reference preview requires a CLI-initialized database before MCP starts. | read-only open rejects a SQLite file without the records schema |

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then copy each PR test file with `git show origin/<branch>:tests/<file> > <dir>/tests/<file>`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed above to `src/store.ts`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.

The fault-injection tests use SQLite triggers on a temporary database file through `node:sqlite`. They need no network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `src/store.ts` with whitespace collapsed, and its replacement.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `!value \|\| typeof value !== 'object' \|\| Array.isArray(value)` | `!value \|\| typeof value !== 'object'` |
| M02 | `!value.trim() \|\|` | (deleted) |
| M03 | `!value.isWellFormed() \|\|` | (deleted) |
| M04 | `value.includes('\0') \|\|` | (deleted) |
| M05 | `Buffer.byteLength(value, 'utf8') > size` | `Buffer.byteLength(value, 'utf8') >= size` |
| M06 | `!Number.isSafeInteger(value) \|\|` | (deleted) |
| M07 | `value < min \|\|` | `value <= min \|\|` |
| M08 | `value > max) throw` | `value >= max) throw` |
| M09 | `(?:\.(\d{1,3}))?Z$/` | `(?:\.(\d{1,3}))?Z/` |
| M10 | `!Number.isFinite(time.getTime()) \|\| time.toISOString() !== canonical` | `!Number.isFinite(time.getTime())` |
| M11 | `return canonical;` | `return text;` |
| M12 | `namespace: bounded(config.namespace, 128)` | `namespace: bounded(config.namespace, 256)` |
| M13 | `integer(row.version, 1, 2)` | `integer(row.version, 1, 3)` |
| M14 | `\|\| withdrawn !== (record.text === null)` | (deleted) |
| M15 | `withdrawn !== (record.withdrawn_at !== null) \|\|` | (deleted) |
| M16 | `bounded(row.text, 65536)` | `bounded(row.text, 65537)` |
| M17 | `this.db.exec('BEGIN IMMEDIATE')` | `this.db.exec('BEGIN')` |
| M18 | `this.db.exec('ROLLBACK')` | `this.db.exec('COMMIT')` |
| M19 | `if (existing.payload_hash !== hash) throw new CortexError('CONFLICT');` | (deleted) |
| M20 | `WHERE principal=? AND namespace=?` | `WHERE ? IS NOT NULL AND namespace=?` |
| M21 | `AND operation=? AND request_key=?` | `AND ? IS NOT NULL AND request_key=?` |
| M22 | `return JSON.parse(String(existing.response)) as Receipt;` | `return {...JSON.parse(String(existing.response)), receipt: randomUUID()} as Receipt;` |
| M23 | `this.db.prepare('INSERT INTO receipts VALUES(?, ?, ?, ?, ?, ?)').run( ...identity, hash, JSON.stringify(result) );` | `void [...identity, hash];` |
| M24 | `if (data.namespace !== undefined && data.namespace !== scope.namespace) { throw new CortexError('UNAUTHORIZED'); }` | (deleted) |
| M25 | `throw new CortexError('UNAUTHORIZED');` | `throw new CortexError('INVALID_INPUT');` |
| M26 | `[source_ref, observed_at, text], () =>` | `[source_ref, observed_at], () =>` |
| M27 | `const text = bounded(data.text, 65536);` | `const text = bounded(data.text, 65535);` |
| M28 | `return this.write(scope, operation, bounded(data.idempotency_key, 256),` | `return this.write(scope, operation, bounded(data.idempotency_key, 255),` |
| M29 | `recorded_at: new Date().toISOString(), withdrawn_at: null` | `recorded_at: observed_at, withdrawn_at: null` |
| M30 | `withdrawn_at IS NULL AND instr` | `instr` |
| M31 | `WHERE namespace=? AND withdrawn_at IS NULL` | `WHERE ? IS NOT NULL AND withdrawn_at IS NULL` |
| M32 | `instr(lower(text),lower(?))>0` | `instr(text,?)>0` |
| M33 | `ORDER BY recorded_at DESC, id ASC` | `ORDER BY recorded_at ASC, id ASC` |
| M34 | `ORDER BY recorded_at DESC, id ASC` | `ORDER BY recorded_at DESC, id DESC` |
| M35 | `.all(namespace, query, limit + 1)` | `.all(namespace, query, limit)` |
| M36 | `truncated: rows.length > limit` | `truncated: rows.length >= limit` |
| M37 | `integer(data.limit, 1, 50)` | `integer(data.limit, 1, 51)` |
| M38 | `if (!current) throw new CortexError('NOT_FOUND');` | `if (!current) throw new CortexError('STALE_VERSION');` |
| M39 | `if (current.version !== version) throw new CortexError('STALE_VERSION');` | (deleted) |
| M40 | `if (version !== 1) throw new CortexError('ALREADY_REVOKED');` | (deleted) |
| M41 | `throw new CortexError('ALREADY_REVOKED')` | `throw new CortexError('STALE_VERSION')` |
| M42 | `SET version=2, text=NULL, withdrawn_at=?` | `SET version=2, withdrawn_at=?` |
| M43 | `[id, version, reason], () =>` | `[id, version], () =>` |
| M44 | `'SELECT version FROM records WHERE namespace=? AND id=?'` | `'SELECT version FROM records WHERE ? IS NOT NULL AND id=?'` |
| M45 | `integer(data.expected_version, 1, Number.MAX_SAFE_INTEGER)` | `integer(data.expected_version, 1, 2)` |
| M46 | `FROM records WHERE namespace=? ORDER BY id LIMIT ?` | `FROM records WHERE namespace=? ORDER BY id DESC LIMIT ?` |
| M47 | `FROM records WHERE namespace=? ORDER BY id LIMIT ?` | `FROM records WHERE ? IS NOT NULL ORDER BY id LIMIT ?` |
| M48 | `.iterate(namespace, MAX_BUNDLE_RECORDS + 1)` | `.iterate(namespace, MAX_BUNDLE_RECORDS)` |
| M49 | `records.length === MAX_BUNDLE_RECORDS \|\| bytes` | `bytes` |
| M50 | `bytes > MAX_BUNDLE_BYTES` | `bytes >= MAX_BUNDLE_BYTES` |
| M51 | `>= MAX_BUNDLE_BYTES) { throw new CortexError('LIMIT_EXCEEDED');` | `> MAX_BUNDLE_BYTES) { throw new CortexError('LIMIT_EXCEEDED');` |
| M52 | `if (Buffer.byteLength(JSON.stringify(result), 'utf8') >= MAX_BUNDLE_BYTES) {` | `if (false) {` |
| M53 | `const result = {...bundle, sha256: sha(bundle)};` | `const result = {...bundle, sha256: sha({...bundle, record_hashes: []})};` |
| M54 | `if (data.schema_version !== 1 \|\| data.namespace` | `if (data.namespace` |
| M55 | `data.namespace !== namespace \|\|` | (deleted) |
| M56 | `data.records.length > MAX_BUNDLE_RECORDS` | `data.records.length >= MAX_BUNDLE_RECORDS` |
| M57 | `if (!(error instanceof CortexError)) throw error;` | (deleted) |
| M58 | `if (!(error instanceof CortexError)) throw error; throw new CortexError('INVALID_BUNDLE');` | `throw error;` |
| M59 | `record_hashes.some((hash, index) => hash !== (data.record_hashes as unknown[])[index]) \|\|` | (deleted) |
| M60 | `data.record_hashes.length !== record_hashes.length \|\|` | (deleted) |
| M61 | `data.sha256 !== sha({schema_version: 1, namespace, records, record_hashes}) \|\|` | (deleted) |
| M62 | `\|\| new Set(records.map(row => row.id)).size !== records.length` | (deleted) |
| M63 | `if (this.db.prepare('SELECT 1 FROM records LIMIT 1').get() \|\| this.db` | `if (this.db` |
| M64 | `\|\| this.db.prepare('SELECT 1 FROM receipts LIMIT 1').get()` | (deleted) |
| M65 | `return this.transaction(() => { if (this.db.prepare('SELECT 1 FROM records` | `return ((f: () => unknown) => f())(() => { if (this.db.prepare('SELECT 1 FROM records` |
| M66 | `PRAGMA busy_timeout = 3000` | `PRAGMA busy_timeout = 0` |
| M67 | `this.db.prepare('SELECT namespace,id,version,source_ref,observed_at,recorded_at,text,withdrawn_at FROM records LIMIT 0');` | (deleted) |

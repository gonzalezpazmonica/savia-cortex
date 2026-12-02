# Mutation audit of src/cli.ts

**Date:** 2026-11-29 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the local CLI. It mutated `src/cli.ts` (43 lines) by hand and ran `npm test` once per mutant. The method matches the store.ts audit (`docs/research/store-mutation-audit.md`, PR #26). The suite was the union of the tests on main and the test files of the open test-only PRs #14-#21. No new tool or dependency was used. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `src/` has no diff on this branch.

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

The unmutated union passes 66 of 66 tests. Only cli_surface.test.ts, concurrent_writes.test.ts and reference.test.ts start the CLI.

## Score

| Suite | Killed | Survived | Equivalent | Score (killed / non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|
| Union before this audit | 23 | 8 | 3 | 23/31 = 74.2 % | 23/34 = 67.6 % |
| Union + `tests/cli_mutation_survivors.test.ts` | 30 | 1 | 3 | 30/31 = 96.8 % | 30/34 = 88.2 % |

The remaining survivor, C21, needs a DECISION (see below). On this branch alone (main tests plus the new file, without the PR tests), the new file kills the seven other survivors by itself. The mutants were rerun against the branch and against the union with the new file, and each one failed only tests in the new file.

## Mutants

Every mutant replaces one exact fragment that occurs once in `src/cli.ts`. A mutant counts as killed when `npm test` exits non-zero.

| ID | Area | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| C01 | arguments | `restore` dropped from the operation list | killed | reference.test.ts: local CLI preserves scope, withdrawal and integrity through restart and restore |
| C02 | arguments | `observe` dropped from the operation list | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+3) |
| C03 | stdin | `Buffer.from(chunk)` → `chunk as Buffer` | **equivalent** | — (see below) |
| C04 | stdin | running size `+=` → `=` (per-chunk check) | killed | cli_surface.test.ts: stdin above 8 MiB is rejected with LIMIT_EXCEEDED |
| C05 | stdin | size limit `>` → `>=` | killed | cli_surface.test.ts: stdin above 8 MiB is rejected with LIMIT_EXCEEDED |
| C06 | stdin | size limit removed | killed | cli_surface.test.ts: stdin above 8 MiB is rejected with LIMIT_EXCEEDED |
| C07 | stdin | UTF-8 decoder `fatal: true` → `false` | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input |
| C08 | stdin | TextDecoder → `Buffer#toString('utf8')` | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input |
| C09 | umask | `process.umask(0o077)` removed | killed | cli_surface.test.ts: the CLI creates the database unreadable by group and others |
| C10 | umask | `0o077` → `0o007` | killed | cli_surface.test.ts: the CLI creates the database unreadable by group and others |
| C11 | umask | `0o077` → `0o066` | **equivalent** | — (see below) |
| C12 | arguments | `args.length !== 3` → `< 3` | killed | cli_surface.test.ts: wrong argument shapes print usage on stderr and exit 2 without touching the database |
| C13 | arguments | unknown-operation check removed | killed | cli_surface.test.ts: wrong argument shapes print usage on stderr and exit 2 without touching the database |
| C14 | arguments | empty scope path check removed | **survived** → killed | cli_mutation_survivors.test.ts: C14 C15: an empty scope or database argument prints usage and exits 2 |
| C15 | arguments | empty database path check removed | **survived** → killed | cli_mutation_survivors.test.ts: C14 C15: an empty scope or database argument prints usage and exits 2 |
| C16 | output | usage on stdout instead of stderr | killed | cli_surface.test.ts: wrong argument shapes print usage on stderr and exit 2 without touching the database |
| C17 | exit code | usage exit code 2 → 1 | killed | cli_surface.test.ts: wrong argument shapes print usage on stderr and exit 2 without touching the database |
| C18 | arguments | `return` after usage removed | killed | cli_surface.test.ts: wrong argument shapes print usage on stderr and exit 2 without touching the database |
| C19 | scope | scope file read as `latin1` instead of `utf8` | **survived** → killed | cli_mutation_survivors.test.ts: C19: the scope file is decoded as UTF-8 |
| C20 | scope | `scopeFrom` validation skipped | killed | cli_surface.test.ts: unusable scope files fail with a typed error and no stack trace |
| C21 | scope/stdin | stdin read before the scope file | **survived** | — DECISION (see below) |
| C22 | stdin | `Store` opened before stdin is read | **survived** → killed | cli_mutation_survivors.test.ts: C22: rejected stdin never creates the database file |
| C23 | store | `store.close()` removed | **equivalent** | — (see below) |
| C24 | output | trailing `\n` on success dropped | **survived** → killed | cli_mutation_survivors.test.ts: C24 C25: each success prints exactly one compact JSON line on stdout |
| C25 | output | result pretty-printed (`null, 2`) | **survived** → killed | cli_mutation_survivors.test.ts: C24 C25: each success prints exactly one compact JSON line on stdout |
| C26 | output | result on stderr instead of stdout | killed | concurrent_writes.test.ts: concurrent CLI writers on one SQLite file serialize without loss (+1) |
| C27 | error map | every `CortexError` → `UNAVAILABLE` | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+4) |
| C28 | error map | `SyntaxError` not mapped to INVALID_INPUT | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+1) |
| C29 | error map | `TypeError` not mapped to INVALID_INPUT | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input |
| C30 | error map | fallback `UNAVAILABLE` → `INVALID_INPUT` | **survived** → killed | cli_mutation_survivors.test.ts: C30: a database path SQLite cannot open is UNAVAILABLE |
| C31 | error output | error message added to the JSON | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+4) |
| C32 | error output | typed error on stdout instead of stderr | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+4) |
| C33 | exit code | error exit code 1 → 2 | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+4) |
| C34 | exit code | error exit code not set (exit 0) | killed | cli_surface.test.ts: malformed stdin maps to typed errors and never echoes input (+4) |

## Equivalent mutants

- **C03** (`Buffer.from(chunk)` → `chunk as Buffer`). The CLI never calls `process.stdin.setEncoding`, so every chunk is already a `Buffer`. `Buffer.from` only copies it. Byte counting, the limit and decoding are unchanged.
- **C11** (umask `0o077` → `0o066`). The umask differs only in the execute bits. The CLI creates only the SQLite file and its rollback journal, and SQLite creates them with mode `0644` at most, without execute bits. The CLI creates no directories. Both masks give `0600`.
- **C23** (`store.close()` removed). The store uses the default rollback journal, not WAL, and every operation commits before `execute` returns. At process exit the OS releases the handle. The committed data and its visibility to the next process are the same. No spec defines a resource or timing effect of the close for a short-lived CLI process.

## Survivors

Every survivor except C21 had its behavior fixed by SC-006, the reference preview or the merged code. None revealed a defect, so there is no HALLAZGO.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| C14, C15 | The merged code rejects an empty scope or database argument with the usage line and exit 2, like any other wrong argument shape. Without the checks, an empty scope path fails later as `UNAVAILABLE`, and an empty database path makes `node:sqlite` open a temporary database, so `export` succeeds with exit 0 and stores nothing durable. | C14 C15: an empty scope or database argument prints usage and exits 2 |
| C19 | The scope file is JSON, and the merged code reads it as UTF-8. Under `latin1` a non-ASCII namespace changes, so writes land in another namespace and the export names the wrong one. | C19: the scope file is decoded as UTF-8 |
| C22 | SC-006 asks to validate inputs before storage. The merged code parses stdin before it opens the store. The suite already requires that wrong arguments and a missing scope leave no database file (cli_surface.test.ts). The new test extends this to malformed JSON, invalid UTF-8 and oversized stdin. | C22: rejected stdin never creates the database file |
| C24, C25 | The merged code prints one compact JSON document followed by `\n`. The reference preview captures export stdout and passes it to `restore`. The store audit's export bound (`MAX_BUNDLE_BYTES - 1` bytes plus `\n`) depends on this exact framing. Pretty-printing would push a valid export above the 8 MiB stdin limit of `restore`. | C24 C25: each success prints exactly one compact JSON line on stdout |
| C30 | The merged code maps errors that are not `CortexError`, `SyntaxError` or `TypeError` to `UNAVAILABLE`. A database path SQLite cannot open, such as a directory, is the clearest case. The test pins only that case. The open DECISION on the code for a missing scope file (cli-surface-tests) stays open, and the test does not touch it. | C30: a database path SQLite cannot open is UNAVAILABLE |

### C21: DECISION

The mutant reads stdin before the scope file. The two orders differ only when both inputs are bad: an unreadable scope with oversized stdin gives `INVALID_INPUT` or `UNAVAILABLE` today and `LIMIT_EXCEEDED` under the mutant. No spec, contract or document fixes which error wins. A test would freeze an incidental precedence, so this audit adds none. The operator should decide whether the scope check must come first. The threat model's "deny by default" could support that order.

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then copy each PR test file with `git show origin/<branch>:tests/<file> > <dir>/tests/<file>`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed below to `src/cli.ts`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.

The new tests start fresh CLI processes on temporary directories with synthetic data. They need no network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `src/cli.ts` and its replacement. `↵` marks a line break.

| ID | Original fragment | Replacement |
|---|---|---|
| C01 | `'export', 'restore'] as const` | `'export'] as const` |
| C02 | `['observe', 'search',` | `['search',` |
| C03 | `Buffer.from(chunk);` | `chunk as Buffer;` |
| C04 | `size += bytes.length;` | `size = bytes.length;` |
| C05 | `size > MAX_BUNDLE_BYTES` | `size >= MAX_BUNDLE_BYTES` |
| C06 | `if (size > MAX_BUNDLE_BYTES) throw new CortexError('LIMIT_EXCEEDED');` | (deleted) |
| C07 | `{fatal: true}` | `{fatal: false}` |
| C08 | `new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))` | `Buffer.concat(chunks).toString('utf8')` |
| C09 | `process.umask(0o077);` | (deleted) |
| C10 | `process.umask(0o077);` | `process.umask(0o007);` |
| C11 | `process.umask(0o077);` | `process.umask(0o066);` |
| C12 | `args.length !== 3` | `args.length < 3` |
| C13 | `!command \|\| ` | (deleted) |
| C14 | `!configPath \|\| ` | (deleted) |
| C15 | ` \|\| !databasePath` | (deleted) |
| C16 | `process.stderr.write('Usage:` | `process.stdout.write('Usage:` |
| C17 | `process.exitCode = 2;` | `process.exitCode = 1;` |
| C18 | `process.exitCode = 2;↵ return;` | `process.exitCode = 2;` |
| C19 | `readFileSync(configPath, 'utf8')` | `readFileSync(configPath, 'latin1')` |
| C20 | `const scope = scopeFrom(JSON.parse(` | `const scope = (JSON.parse(` |
| C21 | `const scope = …;↵ const input = await readInput();` | the two lines swapped |
| C22 | `const input = await readInput();↵ const store = new Store(databasePath);` | the two lines swapped |
| C23 | `store.close();` | (deleted) |
| C24 | `store.execute(scope, command, input)) + '\n'` | `store.execute(scope, command, input))` |
| C25 | `JSON.stringify(store.execute(scope, command, input))` | `JSON.stringify(store.execute(scope, command, input), null, 2)` |
| C26 | `process.stdout.write(JSON.stringify(store` | `process.stderr.write(JSON.stringify(store` |
| C27 | `error instanceof CortexError ? error.code :` | `error instanceof CortexError ? 'UNAVAILABLE' :` |
| C28 | `error instanceof SyntaxError \|\| ` | (deleted) |
| C29 | ` \|\| error instanceof TypeError` | (deleted) |
| C30 | `: 'UNAVAILABLE';` | `: 'INVALID_INPUT';` |
| C31 | `JSON.stringify({error: code})` | `JSON.stringify({error: code, detail: String(error)})` |
| C32 | `process.stderr.write(JSON.stringify({error: code}) + '\n');` | `process.stdout.write(JSON.stringify({error: code}) + '\n');` |
| C33 | `process.exitCode = 1;↵});` | `process.exitCode = 2;↵});` |
| C34 | `process.exitCode = 1;↵});` | `});` |

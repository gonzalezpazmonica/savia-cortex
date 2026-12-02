# Mutation audit of src/mcp.ts

**Date:** 2026-11-30 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the MCP stdio adapter. It mutated `src/mcp.ts` (136 lines) by hand and ran `npm test` once per mutant. The suite was the union of the tests on main and the MCP test files of the open PRs #8, #11 and #12. No new tool or dependency was used. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `src/` has no diff on this branch.

## Union under test

A detached worktree at the base commit received each PR's test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed. #8 changes `tests/mcp.test.ts`, so its version was copied next to main's as `mcp_pr8.test.ts` and both ran.

| PR | Branch (`origin/agent/…`) | SHA | Test file | In the union |
|---|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts | yes |
| #8 | overnight-20261129-cortex-continuacion | `bb5ce5b55899f7b4c3ac1d09240b2aaa387da22c` | mcp.test.ts (as mcp_pr8.test.ts) | yes, both tests |
| #11 | cortex-mcp-disconnect | `092d19783f76197f6f5f88f2c485580b5a7eadff` | mcp_disconnect.test.ts | **no**: all three tests fail on main's `src/mcp.ts`; they expect the `{"event":"SHUTDOWN"}` line that #11 adds |
| #12 | cortex-mcp-input-limits | `1eca3de563c8d3b22958681e7539dbfb3b940973` | mcp_limits.test.ts | partly: "a foreign record is denied exactly like an absent one" runs. "MCP rejects invalid, oversized and unknown calls…" was skipped: on main, array arguments get the SDK schema error instead of `Invalid Cortex tool arguments` |

`tests/sqlite_fts5_probe.test.ts` from #8 does not touch `src/mcp.ts` and was left out. The unmutated union passes 6 tests and skips 1.

## Score

Out of scope means the mutant sits on lines that #11 or #12 rewrite. Those mutants were run and listed, but they count neither as killed nor as survivors, and no test was written for them.

| Suite | Killed | Survived | Equivalent | Out of scope (#11/#12) | Score (killed / in scope, non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|---|
| Union before this audit | 10 | 32 | 3 | 6 | 10/42 = 23.8 % | 10/51 = 19.6 % |
| Union + `tests/mcp_mutation_survivors.test.ts` | 41 | 1 | 3 | 6 | 41/42 = 97.6 % | 41/51 = 80.4 % |

The remaining survivor, M27, is killed by #12's skipped test once #12 lands. That was checked on #12's own code (see below), so no duplicate test was written.

On this branch alone (main's tests plus the new file, without the PR tests), the new file kills 29 of the 32 survivors. M19, M20 and M39 also survive there, and #8's tests kill them in the union. Each mutant was rerun against the branch. Every mutant the new file kills fails at least one test in that file.

## Mutants

Every mutant replaces one exact fragment that occurs once in `src/mcp.ts`. A mutant counts as killed when `npm test` exits non-zero. Test files: `mcp.test.ts` is main's, `mcp_pr8.test.ts` is #8's, `survivors` is `tests/mcp_mutation_survivors.test.ts`.

| ID | Area | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | input schema | query maxLength 1024 -> 1025 | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M02 | input schema | query minLength 1 -> 0 | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M03 | input schema | limit maximum 50 -> 51 | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M04 | input schema | limit minimum 1 -> 0 | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M05 | input schema | search additionalProperties false -> true | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M06 | input schema | search required drops `limit` | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M07 | input schema | status additionalProperties false -> true | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M08 | output schema | hits maxItems 50 -> 51 | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M09 | output schema | hit items additionalProperties false -> true | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M10 | output schema | search output required drops `truncated` | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M11 | output schema | status output required drops `mode` | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M12 | output schema | search output additionalProperties false -> true | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M13 | tool list | search readOnlyHint true -> false | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M14 | tool list | status readOnlyHint true -> false | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M15 | tool list | `cortex_search` renamed in the list | killed | mcp.test.ts: official MCP client discovers read-only tools and searches within its configured namespace (+1) |
| M16 | tool list | tools/list publishes only the first tool | killed | mcp.test.ts: official MCP client discovers read-only tools and searches within its configured namespace (+1) |
| M17 | status | mode `reference-read-only` -> `reference` | killed | mcp.test.ts: official MCP client discovers read-only tools and searches within its configured namespace (+1) |
| M18 | result() | text content dropped | **survived** → killed | survivors: search forwards the caller limit and tool results mirror structuredContent as JSON text |
| M19 | server | capabilities gain `listChanged` | killed | mcp_pr8.test.ts: official MCP client discovers scoped read-only tools and sees withdrawals after restart |
| M20 | server | server version changed | killed | mcp_pr8.test.ts: official MCP client discovers scoped read-only tools and sees withdrawals after restart |
| M21 | task rejection | task-augmented calls accepted | out of scope (#12) | — (line 103 rewritten by #12; on main the SDK already refuses task-augmented calls before the handler runs) |
| M22 | arguments | `object()` check on arguments removed | out of scope (#12) | — (line 104 rewritten by #12) |
| M23 | key filter | status accepts extra keys | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces |
| M24 | key filter | search key allowlist removed | killed | mcp.test.ts: official MCP client discovers read-only tools and searches within its configured namespace (+1) |
| M25 | key filter | search allowlist admits `namespace` | killed | mcp.test.ts: official MCP client discovers read-only tools and searches within its configured namespace (+1) |
| M26 | search call | limit not forwarded (fixed 50) | **survived** → killed | survivors: published tool schemas are closed, read-only and match the bounds the server enforces (+1) |
| M27 | error mapping | INVALID_INPUT no longer mapped to a protocol error (becomes UNAVAILABLE) | **survived** | — in the union; killed by #12's skipped test on #12's code (see below) |
| M28 | error mapping | every CortexError mapped to INVALID_INPUT | **equivalent** | — (see below) |
| M29 | error mapping | UNAVAILABLE diagnostic not written | **survived** → killed | survivors: a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving |
| M30 | error mapping | storage failure isError true -> false | **survived** → killed | survivors: a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving |
| M31 | error mapping | storage failure text leaks the error | **survived** → killed | survivors: a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving |
| M32 | error mapping | storage failure rethrown as a protocol error | **survived** → killed | survivors: a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving |
| M33 | unknown tool | unknown tool answered as status | out of scope (#12) | — (the `default:` branch is rewritten by #12) |
| M34 | umask | umask 0o077 -> 0o022 | **equivalent** | — (see below) |
| M35 | argv | extra argv accepted (`!== 4` -> `< 4`) | **survived** → killed | survivors: a wrong command line prints usage on stderr, nothing on stdout, and exits 2 |
| M36 | argv | empty scope path accepted | **survived** → killed | survivors: a wrong command line prints usage on stderr, nothing on stdout, and exits 2 |
| M37 | argv | usage exit code 2 -> 1 | **survived** → killed | survivors: a wrong command line prints usage on stderr, nothing on stdout, and exits 2 |
| M38 | argv | usage written to stdout | **survived** → killed | survivors: a wrong command line prints usage on stderr, nothing on stdout, and exits 2 |
| M39 | Store | Store opened read-write | killed | mcp_pr8.test.ts: read-only MCP startup rejects a missing database without creating files |
| M40 | onclose | store not closed on server close | out of scope (#11) | — (line 99 rewritten by #11) |
| M41 | onerror | protocol error diagnostic dropped | **survived** → killed | survivors: a malformed frame is reported on stderr as MCP_PROTOCOL_ERROR and stdout stays pure JSON-RPC (+1) |
| M42 | maxBufferSize | 256 KiB -> SDK default (10 MiB) | **survived** → killed | survivors: a frame of 262144 bytes is served and a larger one is refused without being processed |
| M43 | maxBufferSize | 256 KiB -> 512 KiB | **survived** → killed | survivors: a frame of 262144 bytes is served and a larger one is refused without being processed |
| M44 | diagnostic() | writes to stdout | killed | mcp_pr8.test.ts: read-only MCP startup rejects a missing database without creating files (+4 in survivors) |
| M45 | diagnostic() | adds a stack trace to the line | killed | mcp_pr8.test.ts: read-only MCP startup rejects a missing database without creating files (+4 in survivors) |
| M46 | main() | CortexError code replaced by UNAVAILABLE | **survived** → killed | survivors: a startup failure exits 1 with one diagnostic code on stderr and nothing on stdout |
| M47 | main() | SyntaxError -> UNAVAILABLE | **survived** → killed | survivors: a startup failure exits 1 with one diagnostic code on stderr and nothing on stdout |
| M48 | main() | startup failure exit code 1 -> 0 | **survived** → killed | survivors: a startup failure exits 1 with one diagnostic code on stderr and nothing on stdout |
| M49 | main() | connect failure no longer closes the server | **equivalent** | — (see below) |
| M50 | stdin end | stdin end no longer closes the server | out of scope (#11) | — (line 129 rewritten by #11) |
| M51 | call schema | `task` dropped from the call schema pick | out of scope (#12) | — (lines 11-15 rewritten by #12) |

## Equivalent mutants

- **M28** (`error instanceof CortexError && error.code === 'INVALID_INPUT'` → `error instanceof CortexError`). The handler passes `store.execute` only `{query, limit}`, never `namespace`. So `execute` cannot throw `UNAUTHORIZED`, and the search branch throws only `INVALID_INPUT` from `bounded` and `integer`. SQLite failures are not `CortexError`. No input reaches a `CortexError` with any other code.
- **M34** (`umask(0o077)` → `umask(0o022)`). The server creates no file. It opens the database read-only, the store does not enable WAL, and a read-only rollback-journal connection writes no journal. `mcp_pr8.test.ts` checks that a failed startup leaves no file. The umask is a defense for future writes, and nothing on main can observe it.
- **M49** (drop `await server.close()` when `connect` fails). `server.connect` rejects only when the transport's `start()` throws, and `StdioServerTransport.start()` throws only when it was already started. A freshly built transport is started exactly once, so the branch cannot run.

## M27 and #12

M27 sits on a line #12 keeps (`if (error instanceof CortexError && error.code === 'INVALID_INPUT') throw invalidInput();`). #12's test "MCP rejects invalid, oversized and unknown calls as typed InvalidParams before any data read" pins it, but that test cannot run on main. The same replacement was applied to `src/mcp.ts` in a detached worktree at `1eca3de` (#12), and `node --test tests/mcp_limits.test.ts` failed that test. Unmutated, #12 passes. The same check kills M23 and M24 on #12. The new test file kills M23 through the status-schema check, and main's test already kills M24. M27 was left to #12 so that no assertion repeats an open PR's test of the exact denial shape.

## Survivors and the tests that now kill them

Every survivor in scope had its behavior fixed by SC-003, docs/contracts/mcp-v0.md, the threat model, the reference preview or the merged code, so none needed a DECISION. None revealed a defect, so there is no HALLAZGO. The tests assert that a call is denied, not how. The exact denial shape and disconnect behavior belong to #12 and #11.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M01-M14, M23 | SC-003: tool inputs and outputs have schemas with explicit limits. mcp-v0: inputs and outputs are bounded and schema validated. The reference preview says search accepts only `query` and `limit` and that the server is read-only. Each published bound is derived from the server's behavior: the largest accepted query, the smallest and largest accepted limit, required keys, and rejected extra keys on both tools. Every object node in the published schemas must be closed and require every property it declares. `hits.maxItems` must equal the largest accepted limit, and both tools carry `readOnlyHint: true`. Contract v0 does not freeze names or schemas, so the test checks these properties rather than a snapshot. | published tool schemas are closed, read-only and match the bounds the server enforces |
| M18, M26 | The reference preview says search returns structured hits and a truncation flag for the caller's `limit`. `result()` mirrors `structuredContent` as one JSON text block. | search forwards the caller limit and tool results mirror structuredContent as JSON text |
| M29-M32 | SC-003: diagnostics go to stderr and redact content. mcp-v0: errors are typed. The threat model lists logs exposing source text. A renamed `records` table makes storage fail. The call must return `isError` with the text `UNAVAILABLE` and no structured content, stderr must carry `{"error":"UNAVAILABLE"}` and no storage detail, and the server must keep serving. | a storage failure is an UNAVAILABLE tool error with a redacted stderr code, and the server keeps serving |
| M35-M38 | SC-003: stdout carries protocol messages only. The reference preview documents the two-path command line, and the merged code exits 2 with a usage line on stderr. | a wrong command line prints usage on stderr, nothing on stdout, and exits 2 |
| M46-M48 | The merged `main().catch` maps a startup failure to one stderr code (the CortexError code, INVALID_INPUT for JSON syntax, otherwise UNAVAILABLE) and exits 1. SC-003 keeps stdout for protocol frames. | a startup failure exits 1 with one diagnostic code on stderr and nothing on stdout |
| M41 | Same SC-003 diagnostic rule. A malformed frame is reported as `MCP_PROTOCOL_ERROR` on stderr without echoing input, and the session keeps serving. | a malformed frame is reported on stderr as MCP_PROTOCOL_ERROR and stdout stays pure JSON-RPC |
| M42, M43 | SC-003: oversized payloads are rejected. The threat model asks for bounded inputs. The merged code sets the stdio read buffer to 256 KiB. A frame of exactly 262144 bytes is served. A frame of 262145 bytes is not processed, a `MCP_PROTOCOL_ERROR` code goes to stderr, and later frames are not processed either. | a frame of 262144 bytes is served and a larger one is refused without being processed |

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then copy each PR test file with `git show origin/<branch>:tests/<file> > <dir>/tests/<file>` (#8's `mcp.test.ts` as `mcp_pr8.test.ts`). Leave out `mcp_disconnect.test.ts` and mark #12's first test `test.skip`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement below to `src/mcp.ts`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.

The new tests use synthetic records, a temporary SQLite file and child processes of the local server. They need no network, model or new dependency. Each child process has a SIGKILL fallback.

## Appendix: exact replacements

Each row gives the fragment of `src/mcp.ts` with whitespace collapsed, and its replacement.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `minLength: 1, maxLength: 1024,` | `minLength: 1, maxLength: 1025,` |
| M02 | `minLength: 1, maxLength: 1024,` | `minLength: 0, maxLength: 1024,` |
| M03 | `limit: {type: 'integer', minimum: 1, maximum: 50}` | `limit: {type: 'integer', minimum: 1, maximum: 51}` |
| M04 | `limit: {type: 'integer', minimum: 1, maximum: 50}` | `limit: {type: 'integer', minimum: 0, maximum: 50}` |
| M05 | `required: ['query', 'limit'], additionalProperties: false,` | `required: ['query', 'limit'], additionalProperties: true,` |
| M06 | `required: ['query', 'limit'],` | `required: ['query'],` |
| M07 | `inputSchema: {type: 'object', properties: {}, additionalProperties: false},` | `inputSchema: {type: 'object', properties: {}, additionalProperties: true},` |
| M08 | `type: 'array', maxItems: 50,` | `type: 'array', maxItems: 51,` |
| M09 | `required: ['record_id', 'version', 'source_ref', 'observed_at'], additionalProperties: false,` | `… additionalProperties: true,` |
| M10 | `required: ['hits', 'truncated'],` | `required: ['hits'],` |
| M11 | `required: ['status', 'mode'],` | `required: ['status'],` |
| M12 | `required: ['hits', 'truncated'], additionalProperties: false,` | `required: ['hits', 'truncated'], additionalProperties: true,` |
| M13 | `}, annotations: {readOnlyHint: true}, }, ];` (search) | `}, annotations: {readOnlyHint: false}, }, ];` |
| M14 | `}, annotations: {readOnlyHint: true}, }, {` (status) | `}, annotations: {readOnlyHint: false}, }, {` |
| M15 | `name: 'cortex_search',` | `name: 'cortex_query',` |
| M16 | `() => ({tools})` | `() => ({tools: tools.slice(0, 1)})` |
| M17 | `mode: 'reference-read-only'}` | `mode: 'reference'}` |
| M18 | `content: [{type: 'text', text: JSON.stringify(structuredContent)}]` | `content: []` |
| M19 | `capabilities: {tools: {}},` | `capabilities: {tools: {listChanged: true}},` |
| M20 | `version: '0.1.0-preview'}` | `version: '0.1.0'}` |
| M21 | `if (params.task) throw invalidInput();` | (deleted) |
| M22 | `const args = object(params.arguments ?? {});` | `const args = (params.arguments ?? {}) as Record<string, unknown>;` |
| M23 | `if (Object.keys(args).length > 0) throw invalidInput();` | (deleted) |
| M24 | `if (Object.keys(args).some(key => key !== 'query' && key !== 'limit')) throw invalidInput();` | (deleted) |
| M25 | `key !== 'query' && key !== 'limit'` | `key !== 'query' && key !== 'limit' && key !== 'namespace'` |
| M26 | `limit: args.limit}` | `limit: 50}` |
| M27 | `if (error instanceof CortexError && error.code === 'INVALID_INPUT') throw invalidInput();` | (deleted) |
| M28 | `error instanceof CortexError && error.code === 'INVALID_INPUT'` | `error instanceof CortexError` |
| M29 | `diagnostic('UNAVAILABLE'); return {isError: true` | `return {isError: true` |
| M30 | `return {isError: true, content: [{type: 'text', text: 'UNAVAILABLE'}]};` | `return {isError: false, content: [{type: 'text', text: 'UNAVAILABLE'}]};` |
| M31 | `content: [{type: 'text', text: 'UNAVAILABLE'}]};` | `content: [{type: 'text', text: String(error)}]};` |
| M32 | `return {isError: true, content: [{type: 'text', text: 'UNAVAILABLE'}]};` | `throw error;` |
| M33 | `throw new McpError(ErrorCode.InvalidParams, 'Unknown Cortex tool', {code: 'UNKNOWN_TOOL'});` | `return result(status);` |
| M34 | `process.umask(0o077);` | `process.umask(0o022);` |
| M35 | `process.argv.length !== 4` | `process.argv.length < 4` |
| M36 | `!scopePath \|\| !databasePath` | `!databasePath` |
| M37 | `process.exitCode = 2;` | `process.exitCode = 1;` |
| M38 | `process.stderr.write('Usage:` | `process.stdout.write('Usage:` |
| M39 | `new Store(databasePath, true)` | `new Store(databasePath)` |
| M40 | `server.onclose = () => store.close();` | (deleted) |
| M41 | `server.onerror = () => diagnostic('MCP_PROTOCOL_ERROR');` | (deleted) |
| M42 | `, {maxBufferSize: 256 * 1024}` | (deleted) |
| M43 | `maxBufferSize: 256 * 1024` | `maxBufferSize: 512 * 1024` |
| M44 | `process.stderr.write(JSON.stringify({error: code})` | `process.stdout.write(JSON.stringify({error: code})` |
| M45 | `JSON.stringify({error: code})` | `JSON.stringify({error: code, detail: new Error().stack})` |
| M46 | `diagnostic(error instanceof CortexError ? error.code :` | `diagnostic(error instanceof CortexError ? 'UNAVAILABLE' :` |
| M47 | `error instanceof SyntaxError ? 'INVALID_INPUT' : 'UNAVAILABLE'` | `'UNAVAILABLE'` |
| M48 | `process.exitCode = 1; });` | `process.exitCode = 0; });` |
| M49 | `await server.close(); throw error;` | `throw error;` |
| M50 | `process.stdin.once('end', () => void server.close().catch(() => diagnostic('UNAVAILABLE')));` | (deleted) |
| M51 | `pick({name: true, task: true})` | `pick({name: true})` |

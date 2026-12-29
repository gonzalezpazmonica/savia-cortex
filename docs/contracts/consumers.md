# What consumers of Cortex rely on

Two programs use Cortex today: **a consumer by command line** and **a consumer that imports modules**. This page is what they can count on when they update. Each promise has a number and a test of the same number in [`tests/consumer_contract.test.ts`](../../tests/consumer_contract.test.ts).

**To change a promise**, change this page and its test in the same change, and say it in the [CHANGELOG](../../CHANGELOG.md): what breaks and what the consumer has to do.

“Record” is a note with its identifier. A “reference” is `record_id`, `version`, `source_ref`, `observed_at`.

## Promised

### Command line

- **P01** `node --experimental-strip-types --disable-warning=ExperimentalWarning src/cli.ts <command> <scope.json> <database>` reads JSON on stdin and answers one JSON line on stdout. Without the second option Node may add lines of its own to stderr, which are not JSON. It needs no more environment than `HOME`, `PATH`, `LANG` and the `CORTEX_` variables; `CORTEX_STATE_DIR` chooses the folder of the key and of the copy of the ledger. Inside a `node --test` run (Node sets `NODE_TEST_CONTEXT`), set `CORTEX_STATE_DIR` to a temporary folder: without it, or with the default folder, a command that would use that folder fails with `UNAVAILABLE`, even under another `HOME`, after a line on stderr that says why and is not JSON. The scope is `{principal, namespace}`, with an optional `expires_at`: once it has passed, every command of this page fails with `IDENTITY_EXPIRED`.
- **P02** `batch` takes `{schema_version: 1, observe: [{source_ref, observed_at, text, idempotency_key, kind?, project?, replaces?, reason_code?}], retire: [{record_id, expected_version, reason, idempotency_key, reason_code?}]}` and answers `observe` and `retire` rows in the order asked (`record_id`, `version`, `receipt`, `replayed`, `state`: `active` or `withdrawn`), plus `watermark` when it retires or replaces. `replaces` is a list of 1 to 20 `{record_id, expected_version}`: those notes stop being current and stay as history of the new one, while `retire` erases. One that derives from another of the list, or that the ledger already names as withdrawn, is erased and not kept: the reply does not say so, and `read` answers `withdrawn` for it (P32). `reason_code` is `wrong`, `outdated`, `duplicate`, `private` or `other`, and `other` when it is not given; the free `reason` is not kept. If the batch was applied and the code could not be worked out, `watermark_problem` comes instead of `watermark`.
- **P03** The same `batch` again gives the same receipts, with `replayed: true`, and saves nothing more.
- **P04** `batch` is all or nothing. `INVALID_INPUT`, `WITHDRAWN_BEFORE`, `NOT_FOUND`, `STALE_VERSION`, `CONFLICT` and `ALREADY_REVOKED` mean that nothing was applied.
- **P05** `batch` takes at least ten notes and one retirement, a text of 65536 bytes, and 1024 bytes of `source_ref` and of `reason`.
- **P06** `observe` takes `{source_ref, observed_at, text, idempotency_key, kind?, project?}` and answers `record_id`. `kind` and `project` are optional labels of the consumer, up to 128 bytes each, which Cortex keeps as sent. Any other field is refused with `INVALID_INPUT`, except `namespace`, which must be that of the scope. Text and source read back as sent; `observed_at` in UTC with milliseconds.
- **P07** `export` takes `{}` and answers `schema_version: 4`, `records` (`id`, `version`, `source_ref`, `observed_at`, `recorded_at`, `text`, `withdrawn_at`, `kind`, `project`, `entered_via`, `principal`), `departures` (how each note that is not current left: `record_id`, `how`, `reason_code`, `via`, `at`, `replaced_by`), `history` and `history_left_out` (P33), `watermark`, `sha256` and the fields it seals. `sha256` is that of the compact JSON of the other fields, in the order given.
- **P08** `export` over the backup limit fails with `LIMIT_EXCEEDED`.
- **P09** `restore` takes that bundle, or one of version 1, 2 or 3, on stdin and `CORTEX_WITHDRAWAL_WATERMARK`, into a target with its ledger and no database. What was withdrawn after the export does not come back.
- **P10** `restore` into a database that holds data fails with `TARGET_NOT_EMPTY` and leaves it as it was.
- **P11** `restore` without a watermark fails and writes no record.
- **P12** `status` takes `{}` and answers `{backup: {state}}`: `ok`, `near_limit` or `over_limit`.
- **P13** `status` does not create a database that is not there: it fails.
- **P14** `search` on a database that is not there creates it.
- **P15** `search` takes `{query, limit, kind?, project?}`, gives only notes with that exact `kind` and `project` when asked, and answers `{hits, truncated}`, each hit a reference.
- **P16** `search` gives the latest saved first.
- **P17** `search` matches the query as one contiguous string, brackets included.
- **P18** `find` takes `{query, limit, kind?, project?}`, with at least fourteen words, filters as `search` does, and answers `hits` (a reference plus `matched_terms`) and `truncated`.
- **P19** A withdrawn record is in no `search` or `find`. `get` still answers it: `version: 2`, `text: null`, `withdrawn_at`.
- **P20** A warning is one JSON line `{warning, ...}` on stderr. Beside a reply that worked, the reply is on stdout and the exit code is 0; a refused command may carry warnings too (P21).
- **P21** A failure is exactly one JSON line `{error: CODE, ...}` on stderr, after any warning lines, with exit 1 and nothing on stdout. Read stderr line by line, not as one value. An unknown command or a missing argument exits 2. One exception: `restore` with `CORTEX_PROPOSALS_DB` set may write its reply on stdout and still fail, with its error line and exit 1, when it cannot end the pending proposals: the records are restored.
- **P22** The withdrawal ledger is the file `<database>.withdrawn`.
- **P32** `read` with a `get` step answers each identifier with its `status`. `current`: the fields of the note, `replaces` (the notes it replaced itself) and `earlier_versions` (how many old versions are left). `replaced` or `withdrawn`: `reason_code`, `via`, `at`, `replaced_by` and `current` (the note in force at the end of the chain, or `null`), without text; what is not known is `null`, or `unknown` for `via`. `not_found`. The rest is in its [contract](read-v1.md).
- **P33** A plain `export` carries no replaced text and says how many it leaves out in `history_left_out`. `export` with `{history: true}` carries them in `history` (`record_id`, `text`). `restore` gives them back as history, never as current notes, and answers how many in `history`.

### Imported modules — transitional (“de paso”)

Promised only until the consumer moves to **public batch reading**: `cortex read`, a command that reads several records, and searches and reads them, in one start (P32). New consumers should not import `src/`.

- **P23** `identity.ts`: `loadIdentity(path)` gives `.scope`; `isExpired(identity)` says whether it has run out.
- **P24** `store.ts`: `new Store(database, true)` neither creates the database nor writes in it.
- **P25** `store.execute(scope, 'get', {record_id}, budget)` gives `record_id`, `version`, `source_ref`, `observed_at`, `recorded_at`, `text`, `withdrawn_at`; `NOT_FOUND` if it is not there.
- **P26** `execute` with `search` answers as the command does: latest first.
- **P27** `execute` with `find` works on a read-only store and answers as the command does.
- **P28** `execute` with `status` answers `{backup: {state}}`.
- **P29** `mcp_budget.ts`: `readBudget(env)` reads `CORTEX_MCP_DEADLINE_MS` and `CORTEX_MCP_WORK_CAP`; `execute` obeys its result.
- **P30** `store.warnings` holds the warnings of the calls made; `store.close()` closes. Errors carry their code in `code`.
- **P31** (“de paso”) A file copy of the database has a table `records`, one row per record, which a consumer counts when `export` is over its limit. Public batch reading does not replace this; nothing does yet.

## Not promised

- The text of `detail`, of the usage line and of messages; other fields of errors and warnings.
- The extra `cause` line that `CORTEX_DIAGNOSE=1` adds after an error.
- The value of `watermark`, `receipt` and `record_id` beyond being strings to keep and give back.
- The order of `find` hits, its `outcome`, `terms` and ranking.
- Timings, and the size or layout of the database and of the state folder, apart from P22 and P31.
- Which code an importer gets for a missing or unreadable database, or for a write on a read-only store.
- Anything else in `src/`: other exports, constructor options, operations and tables.
- The MCP server has its own [contract](mcp-v0.md). The minimum Node.js is `engines.node` in `package.json`.

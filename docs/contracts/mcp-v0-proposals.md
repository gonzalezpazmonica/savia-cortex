# MCP proposal tools (contract v0 addendum)

**Status:** proposed, as the [MCP contract](mcp-v0.md) is; names and schemas are not frozen. It describes slices S6 and S7 of the [G2 plan](../plans/g2-mcp-stdio.md) under [SC-008](../specs/SC-008-mcp-proposals.md) and the [S6](receipts/EC-04-S6-grant.md) and [S5b and S7](receipts/EC-04-S5b-S7-grant.md) grant receipts. Nothing over MCP accepts or rejects a proposal: that is the [local command](#the-local-command) only.

## Launch

```text
node --experimental-strip-types src/mcp.ts <scope.json> <database> [--proposals <proposal-store> [--form] [--tidy] [--criteria] [--names]]
```

The proposal tools exist only when the launch names a proposal store with `--proposals`. Without it the server publishes the read tools alone, their names answer `UNKNOWN_TOOL`, and no file is created. No environment variable publishes them: `CORTEX_PROPOSALS_DB` is read by the command line only: by `restore`, and by `search`, `find` and `read` to [mark disputed hits](../specs/SC-019-A1-pending-contradiction.md).

`--form`, last and only with `--proposals`, is off by default. With it the server asks the person through an MCP form and applies the answer, as [SC-008 annex A2](../specs/SC-008-A2-form-approval.md) (proposed) describes; it amends what this page says about accepting over MCP.

`--tidy`, after it and only with `--proposals`, is off by default. With it the server publishes the tools of the [tidy tray](mcp-v0.md#the-tidy-tray), which lives in this store ([SC-021](../specs/SC-021-tidy-in-conversation.md), proposed). Without `--form` it can show the tray and gives the terminal command to answer.

The proposal store is a SQLite file of its own, created with mode 0600. The server refuses to start (`INVALID_INPUT`) when the path is the main database, a link or hard link to it or one of its side files, and (`UNAVAILABLE`) when the file is open to group or others. The main database is opened first, read-only, so a missing one creates nothing. `CORTEX_PROPOSAL_TTL_MS` sets the lifetime of new proposals (7 days by default). With `--proposals` the largest input frame grows from the read server's limit to 512 KiB, so that a text within bounds is not cut off by its JSON escaping.

## Tools

`cortex_propose_observe`, `cortex_propose_correct` and `cortex_propose_revoke` take the fields and bounds of the [SC-008 tool contract](../specs/SC-008-mcp-proposals.md#tool-contract), and the correction those of its [annex A3](../specs/SC-008-A3-correction-and-duplicates.md). The input schemas are closed, `provenance` included. What an assistant need not know is optional ([SC-003-A2](../specs/SC-003-A2-warnings-and-errors.md), proposed): `text` is enough to propose a note; a revocation needs `record_id`, `expected_version` and `reason`; a correction, those and `text`. `kind` and `project` are optional in a note and in a correction ([below](#kind-and-project)). `provenance.source_ref` missing is stored as `not declared`, `provenance.observed_at` as the time of the server, `expected_version` of a note as 0. Without `idempotency_key` it is derived from the content sent, so a repeat returns the same receipt while its proposal is pending or what it asked is done; once a note is saved, proposing its text again answers `ALREADY_SAVED`; after a rejection, expiry or failure, or once the saved note has been withdrawn, the same call makes a new proposal. No argument names a namespace, a principal, a state or a decision: identity and namespace come from the scope file read at launch. The descriptions say when to propose, that nothing is saved yet and what to tell the person; the one of `cortex_propose_revoke` warns that acceptance erases the text and cannot be undone ([SC-003-A1](../specs/SC-003-A1-server-instructions.md), proposed). `source_ref` says that `cortex_find` counts the notes with the same source together. The published `maxLength` values count characters; the server enforces UTF-8 bytes.

**Correct or withdraw** ([SC-008 annex A4](../specs/SC-008-A4-correct-over-mcp.md), proposed). `cortex_propose_correct` is for a fact that changed: once accepted, the new text replaces the old one, which is kept as history and is not found any more. `cortex_propose_revoke` is for leaving no trace: it erases the text and that of its earlier versions, and cannot be undone. Both descriptions say so and name the other tool.

**Scope, use and links** ([SC-036](../specs/SC-036-conditions-of-use.md), proposed). A note and a correction take `scope` and `use`; in a correction, missing keeps them and `null` removes them. `cortex_propose_link` takes `record_id`, `expected_version`, `condition_id`, `condition_version` and optionally `provenance` and `idempotency_key`: it proposes that the first note holds only while the second does. It is decided in the terminal, where both are shown whole, never in a form. A link that is already there answers `ALREADY_SAVED`. A scope with a word that is a withdrawn text is accepted as proposed, and nothing says it over MCP (rule 5 of SC-014); the terminal says that a yes will change nothing (effect `scope_withdrawn`) and does not repeat the word. A circle is refused as `INVALID_INPUT`, a note set aside as `STALE_VERSION`, and a note with no room for another condition as `LIMIT_EXCEEDED`: the person is not asked.

**A text that is already kept.** `cortex_propose_observe` answers `state` `ALREADY_SAVED` with `record_id` and `message`, and stores no proposal; so does `cortex_propose_correct` when the note already says that. A call with an `idempotency_key` used before is a replay and returns its receipt. If a note differs only in spaces, capitals, accents, kind or project, the proposal is stored and `data` carries `similar` (up to 10 record ids) and `message`; the person chooses. A correction to a text that another note holds is stored too, with `already_saved` and `message`: accepting it leaves that note in force and moves the corrected one to the history. These fields are read at the time of the call, as the warnings are, also in a replay. None of them says that a text was withdrawn before (rule 5 of [SC-014](../specs/SC-014-withdrawn-content-seen-again.md)).

**Dates** ([SC-034](../specs/SC-034-review-dates.md), proposed). A note and a correction take `valid_until` or `review_on`, optional, `YYYY-MM-DD`. `cortex_propose_review` takes `record_id`, `expected_version` and one of: a date (with `still_valid: true` if the person checked it), `set_aside: true` or `no_date: true`; `provenance` and `idempotency_key` as in the others. It is decided in the terminal. A client that does not send them works as before.

<a id="kind-and-project"></a>**Kind and project** ([SC-003-A3](../specs/SC-003-A3-record-fields.md), proposed). Up to 128 UTF-8 bytes each, kept as sent, never read from the text. A correction that does not give them keeps those of the old note; a value changes them and `null` takes them away, also when the text stays the same. The form shows them with the exact text: in the line under the question when there is one text, and before each text when there are several. If all of it does not fit uncut, or a name has the quotes `«»` that set the texts apart, nobody is asked and the proposal waits for the terminal. A note saved by a yes in the form says `form` in `entered_via`; one accepted by the local command, `terminal`.

Each `outputSchema` declares closed forms, the success envelope (two, where `ALREADY_SAVED` exists) and the refusal `{"error": "<CODE>"}`, because the SDK client validates `structuredContent` on refusals too.

A successful output is the envelope of the [schema version](mcp-v0.md#schema-version) of its tool (`"5"` for a note and a correction, `"2"` for a revocation, a review and a link, `"1"` for `cortex_proposal_status`), with the SC-008 proposal receipt as `data` and the [warnings](mcp-v0.md#warnings) of the database. `request_id`, `provenance` and `receipt_ref` of the common response are not shipped: `data.receipt` identifies the receipt, and a replay has to answer the same receipt. A receipt reports the creation only; its `state` is always `PENDING`, also in a replay of a proposal that has since ended.

The server stores, apart from the client's claimed `provenance`, the launch principal, the time it received the call and the client name and version declared at initialization, which are untrusted. A name or version the store cannot hold is left out.

`cortex_proposal_status` takes `proposal_id` alone and returns `proposal_id` and `state`; after acceptance also `record_id` and `version`, after a failure also `error`. It never returns text, so it answers also under a clock earlier than the creation of the proposal. An unknown id and another identity's id answer `NOT_FOUND` with the same bytes. It may record an outcome that is already fixed (applied, restored, expired), so it is not marked read-only.

## One database per proposal store

A store is created only for a database that has a restore mark ([annex A1](../specs/SC-008-A1-acceptance-gaps.md)), which any local command opening it for writing creates. On a database without one the server publishes no proposal tool, creates no file and writes `PROPOSALS_UNAVAILABLE_NO_RESTORE_MARK` on stderr: run a command on the database and launch it again. A store used with another database path fails with `UNAVAILABLE` (`PROPOSAL_STORE_MISMATCH`). Every restore replaces the mark; the next operation on the store then ends every pending proposal as `NAMESPACE_RESTORED`.

## Order of checks and errors

Shape and size, then identity expiry, then the idempotency key, then the limits, then a read-only check (the record, for a revocation or a correction; whether the text is already kept, for a note or a correction), then the insert. The key, the limits, the check and the insert happen in one transaction of the proposal store. For these tools the shape is judged before the identity, as SC-008 orders; the read tools keep refusing an expired identity first.

The first two codes are JSON-RPC errors (-32602, `error.data` = `{"code", "action"}`, with `field` and `rule` for `INVALID_INPUT`). The others are tool results `{"isError": true, "structuredContent": {"error": "<CODE>"}, "content": [{"type": "text", "text": "<CODE>"}, {"type": "text", "text": "<action>: <what to do>"}]}` (actions as in the [error table](mcp-v0.md#error-table)), as SC-008 states; this differs from the read tools, whose refusals carry no `structuredContent`.

| Code | When |
|---|---|
| `INVALID_INPUT` | The arguments broke the closed schema or a bound, or the call asked for a task. Refused before any storage access. |
| `UNKNOWN_TOOL` | The name is not published: without `--proposals` that includes these tools; with it, any name that would accept, reject or list. |
| `IDENTITY_EXPIRED` | The launch identity is past `expires_at`, also for an identical replay. Nothing is read or written. |
| `CONFLICT` | The same key, under the same principal, namespace and tool, with other content. |
| `LIMIT_EXCEEDED` | 256 pending proposals of this principal and namespace, or the 64 MiB ceiling of the store. A replay still answers. Also a call without `idempotency_key` whose 100 earlier proposals all ended without leaving the note: send it with a new `idempotency_key`. |
| `NOT_FOUND` | Revoke and correct: the record is absent or belongs to another namespace; both answer the same bytes. |
| `STALE_VERSION` | Revoke and correct: `expected_version` is not the current one. |
| `UNAVAILABLE` | A storage failure, or the proposal store, or the main database during the check of the record or the text, stayed locked for 500 ms. Nothing is stored; stderr gets the code only. |

## The local command

```text
cortex proposals list   <scope.json> <database> <proposal-store> [--all] [--json]
cortex proposals show   <scope.json> <database> <proposal-store> <id> [--json]
cortex proposals accept <scope.json> <database> <proposal-store> <id> --hash <payload_hash> [--json]
cortex proposals reject <scope.json> <database> <proposal-store> <id> [--json]
cortex proposals history <scope.json> <database> <proposal-store> [<record_id> [--with-text]] [--json]
```

All five see only the principal and namespace of the scope file. The default output is plain Spanish for the person who decides. Client text is printed behind a `|` margin, with control, direction and invisible characters escaped and counted, and is cut into lines of at most 72 columns (fewer on a narrower terminal, never under 20), each with its margin, so it cannot pass for a line of the command. `--json` prints one object with `schema_version` 1: `proposals` (list), `proposal` (show), or `outcome` with `state`, `applied`, `error`, `already_decided` and, for a revocation, `watermark`. In a proposal, `text` and `reason` hold `shown` (safe to display) and `exact` (what the hash covers). A pending one carries `effect.code`, what accepting it would do: `saves`, `erases`, `replaces`, `already_saved`, `similar_exists`, `withdrawn_before`, `nothing_changed`, `nothing_gone`, `nothing_same` or `unknown`; `effect` is null once decided. The form reads `effect.code`, never the sentence, and does not ask about a code it does not know.

`accept` applies the change with the principal and namespace of the proposal, only if the hash equals the one shown, and rechecks inside the write transaction: the restore mark, the identity expiry, the proposal expiry and the record version. A refused recheck ends the proposal (`FAILED` with `STALE_VERSION`, `ALREADY_REVOKED`, `NOT_FOUND`, `IDENTITY_EXPIRED` or `NAMESPACE_RESTORED`, or `EXPIRED`). A busy or unreadable database leaves it `PENDING`. The change and its apply receipt are committed together; after an interruption the next operation on the store reads that receipt and marks the proposal `ACCEPTED`, so repeating `accept` returns the first receipt and writes nothing. No final state keeps the proposal text.

Exit status: 0 done or already accepted, 1 refused or failed, 2 wrong arguments. Errors are one JSON line on stderr, followed without `--json` by a sentence for the person.

## Limits

- The hash covers the proposal, so the record and version of a revocation, not how many records derive from it at that moment. `show` counts them when it runs; claims added between `show` and `accept` can raise the number withdrawn.
- An agent that can run commands as the operator can run `accept`. The separation holds for the MCP channel only (SC-008 decision 2).
- A proposal store written before S7 is bound to the database it is first used with; what it kept of ended proposals is erased.
- A copy of the database file put back by hand over the same path carries its old mark and is not detected. If the database is lost after an interrupted acceptance and before anything reads the store, a later restore ends the proposal as `NAMESPACE_RESTORED`.
- A revocation killed between the ledger append and the commit leaves the record visible and listed in the withdrawal ledger (as `revoke` does): the proposal stays `PENDING`. If it is then rejected, a restore from that ledger would still withhold the text.
- A revoke proposal for an already withdrawn record at its current version (2) passes the advisory check; `show` says that nothing will be withdrawn and acceptance ends it as `ALREADY_REVOKED`.
- With `--proposals`, `cortex_status` reports `reference-read-propose` ([SC-009-A1](../specs/SC-009-A1-find-first.md)) and lists the [pending proposals](mcp-v0.md#cortex_status): the records are still read-only for this process; the proposal store is not.
- A call waiting for a locked proposal store or main database is not interrupted. A proposal call with nothing ahead of it starts at once, so a disconnect that follows it does not drop it; every other call waits its turn. On a disconnect, proposal calls still queued are dropped without a reply and store nothing: send them again with the same idempotency key.
- A read interrupted by a crash of a writer leaves a journal that a read-only process cannot recover: until a local command opens the database, proposal calls answer `UNAVAILABLE`.

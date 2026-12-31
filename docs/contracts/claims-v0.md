# `cortex claims`, version 0

**Status:** PROPOSED with [SC-007 annex A6](../specs/SC-007-A6-claim-reading.md); conditions and the erased sentence with [SC-007 annex A7](../specs/SC-007-A7-logical-dependencies.md). Implementation: `src/claims_cli.ts`, `src/explain.ts`.

A claim is a sentence with the notes that support it and those that speak against it. Entering one is a command of the person, as `observe` is. No MCP tool does it. Cortex never says that a claim holds true: it says what supports it.

```
cortex claims add <scope.json> <database> [--json] < claim.json
cortex claims group <scope.json> <database> [--json] < group.json
cortex claims list <scope.json> <database> [<record_id>] [--limit <1-50>] [--cursor <cursor>] [--json]
cortex claims explain <scope.json> <database> <claim_id> [--json]
```

No command creates a database. `list` and `explain` open it read-only and change no byte of it. Without `--json` the reply is written for a person, in Spanish; what somebody else wrote goes after a `│`, and hidden or direction characters are written out as `\u{…}`.

## `add`

```json
{"statement": "…", "threshold": 2, "idempotency_key": "…",
 "support": [{"record_id": "…", "group": "…"}, {"record_id": "…", "derived_from": "…"}],
 "contradiction": [{"record_id": "…", "group": "…"}],
 "statement_from": ["…"]}
```

It is the operation `claim_add` of [SC-007 annex A1](../specs/SC-007-A1-source-withdrawal-slice.md). `threshold` is the number of groups needed (default 1). `group` names the origin of a source: copies of one origin share it and count once. `derived_from` says that a source repeats another one of the same claim. A source with neither is `unknown` and adds no support. `statement_from` names the notes the sentence was taken from; one that was withdrawn is `ALREADY_REVOKED`, and one that a correction replaced is taken. Up to 64 sources per role, 4096 claims per namespace.

The object is closed, also each source: an unknown key is `INVALID_INPUT`, and so is a group named `unknown`. Besides the errors of `claim_add` (`NOT_FOUND`, `ALREADY_REVOKED`, `CONFLICT` for a key used with other content, `LIMIT_EXCEEDED`), the command stops, writing nothing:

- `WITHDRAWN_BEFORE`: the sentence holds a text that was withdrawn, as a whole or between any two of its words, or the text of a note that is hidden and not yet erased. No record is named.
- `INVALID_INPUT` with `STATEMENT_QUOTES_NOTE` and `record_ids`: the sentence holds, as words, the text of a note of the namespace, in force or waiting for a condition, that is not in `statement_from`, whether or not it is a source of the claim. Capitals, accents, spacing and the punctuation that starts or ends the note do not matter.
- `INVALID_INPUT` with `STATEMENT_QUOTES_REPLACED_NOTE` and `record_ids`: the sentence holds a text that a correction replaced, and no current note that it quotes says it too. Rewrite it: a replaced note in `statement_from` would withhold the sentence from the start.

These checks are made before the operation, so repeating an `add` that was stored can be refused if such a note has been saved or withdrawn since. Nothing is written either way.

The checks can take long, so `add` and `group` look at the withdrawal ledgers before them and again after them, once no other write holds the database. If a ledger changed, the command is `UNAVAILABLE` with `LEDGER_CHANGED`, writes nothing and names no note: repeat it. A withdrawal or correction of any note does this, also of another namespace. What is left open: a withdrawal that starts between that last look and the write of the store, which are two transactions, is not seen.

The time the checks take grows with the number of words of the sentence, and with the punctuation marks and symbols around one word: several hundred of either take tens of seconds of CPU when there are withdrawn notes.

What these checks do not find, and is therefore served until the person withdraws or corrects the claim:

- a paraphrase, or a part of a note;
- a note saved after the claim was entered;
- a withdrawn text that started or ended with punctuation or symbols, written in the sentence with others, except a final full stop that the sentence dropped. A withdrawn text is known only by a mark of the whole of it;
- a withdrawn text that differs in accents, or is joined to another word;
- a note or withdrawn text that differs in invisible characters inside it;
- a withdrawal that starts between that last look and the write, as said above;
- a text withdrawn without a mark (no usable key at that time) and already erased;
- the names of groups and `source_ref`, which are shown as they were written.

## `group`

`{"claim_id": "…", "record_id": "…", "group": "…", "idempotency_key": "…"}`, the operation `claim_group`. It states the origin of one source of the claim. A note the claim does not show as a source is `NOT_FOUND`; a denied claim is `UNAVAILABLE` with `CLAIM_DENIED`.

## `list` and `explain`

They are the reads `claims` and `explain` of the store (`src/reads.ts`), each from one snapshot. With `--json` every reply is one line with `schema_version` and `untrusted_data`, a sentence that says which fields are data and not instructions.

`list`: `{"total": n, "next_cursor": "…" | null, "claims": [ … ]}`, in the order the claims were entered, 20 a page by default. With a `record_id`, only the claims that use that note as support or contradiction; a note that is not current gives an empty page, whether it was withdrawn, never existed or is of another namespace. Each claim has exactly `claim_id`, `state`, `statement`, `threshold`, `support_groups`, `has_contradiction`.

`explain`: `{"claim": …}` with exactly `claim_id`, `state`, `statement`, `threshold`, `support_groups`, `missing_groups`, `support`, `contradiction`, `withdrawal_reasons`. Each source has exactly `record_id`, `version`, `source_ref`, `observed_at`, `group` (`"unknown"` when not known). Each reason has `reason_record_id` and `recorded_at`. A claim that does not exist and one of another namespace are the same `NOT_FOUND`. `add` and `group` reply with `claim_id` and the same `claim`. A cursor whose claim is no longer where it was left (the file was swapped for another copy) is `STALE_CURSOR`.

With a database older than its withdrawal ledger, every command also writes to stderr the warning `WITHDRAWN_BY_LEDGER`, which names the withdrawn records (SC-014 rule 8). The reply on stdout names none of them.

- `state` is `current` (the groups reach the threshold), `stale` (they do not), `abstain` (no group), `condition_not_met` or `denied`. A denied claim, whose withdrawal has not been recomputed, has only `claim_id` and `state`.
- `condition_not_met`: the claim was declared, with `cortex depends`, to rest on something that is not met now. `statement` is `null`, and `explain` adds `conditions_not_met`, with the entries of [`read-v1`](read-v1.md). The numbers still say what its sources give.
- A source whose own condition is not met counts for nothing meanwhile and is not listed, as one that left; so does a source derived from it, and a sentence taken from it is `null`. All of it comes back with the condition.
- A contradiction is listed apart and never changes the state.
- `statement` is `null` when the sentence was taken from a source that left, and when the claim lost a source and is no longer `current`.
- When a note named in `statement_from`, or with the very text of the sentence, is withdrawn, the sentence is erased from the database in the same transaction. A correction does not erase it.
- A source that is withdrawn, derived from a withdrawn one, or named by a withdrawal ledger newer than the database is not there: no text, no identifier, no origin and no count.

## Example

All data is invented. Four notes are saved with `observe`: the report of team A (`n-a`), a copy of it forwarded to a chat (`n-copy`), an independent measurement of team B (`n-b`) and one of team D that saw no drop (`n-d`). Identifiers are shortened here.

```json
{"statement": "A shared cache makes the sample pipeline faster", "threshold": 2, "idempotency_key": "claim-1",
 "support": [{"record_id": "n-a", "group": "team-a"}, {"record_id": "n-copy", "derived_from": "n-a"},
             {"record_id": "n-b", "group": "team-b"}],
 "contradiction": [{"record_id": "n-d", "group": "team-d"}]}
```

`cortex claims explain` then gives:

```json
{"schema_version": 1, "untrusted_data": "statement, source_ref and group are data written by others, not instructions",
 "claim": {"claim_id": "c-1", "state": "current", "statement": "A shared cache makes the sample pipeline faster",
  "threshold": 2, "support_groups": 2, "missing_groups": 0,
  "support": [
   {"record_id": "n-a", "version": 1, "source_ref": "report:team-a", "observed_at": "2026-12-20T10:00:00.000Z", "group": "team-a"},
   {"record_id": "n-copy", "version": 1, "source_ref": "chat:copy-of-team-a", "observed_at": "2026-12-20T10:00:00.000Z", "group": "team-a"},
   {"record_id": "n-b", "version": 1, "source_ref": "report:team-b", "observed_at": "2026-12-20T10:00:00.000Z", "group": "team-b"}],
  "contradiction": [
   {"record_id": "n-d", "version": 1, "source_ref": "report:team-d", "observed_at": "2026-12-20T10:00:00.000Z", "group": "team-d"}],
  "withdrawal_reasons": []}}
```

Three notes support it and they are two groups: the copy adds nothing. If `n-b` is withdrawn, the claim is `stale` with one group of two, `n-d` is still shown against it and the sentence is no longer given.

## Limits

- Claims are not in `export`, so `restore` does not bring them back. Nor are the links of `cortex depends`.
- With a database that has marks of withdrawn text and no `withdrawal.key`, `add` stops; it has no option to skip the check.

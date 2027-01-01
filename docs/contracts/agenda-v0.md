# `cortex agenda`, version 0

**Status:** PROPOSED with [SC-027](../specs/SC-027-prospective-memory.md); `due` and `defer` with [its annex A1](../specs/SC-027-A1-attention.md). Implementation: `src/agenda.ts`, `src/agenda_cli.ts`, `src/attention.ts`.

```
cortex agenda add <scope.json> <database> [--json] < intention.json
cortex agenda list <scope.json> <database> [--state <open|closed>] [--limit <1-100>] [--cursor <cursor>] [--json]
cortex agenda show <scope.json> <database> <agenda_id> [--json]
cortex agenda due <scope.json> <database> [--project <project>] [--json]
cortex agenda <resolve|abandon|reopen> <scope.json> <database> [--json] < closing.json
cortex agenda defer <scope.json> <database> [--json] < deferral.json
```

What is still to be done, and whether it asks for attention now. The person writes it in the terminal; no MCP tool writes it. The session start of [`cortex read`](read-v1.md) only reads what is waiting, and [`cortex context`](context-v0.md), also as the tool `cortex_context`, gives what is due in the project it is asked for, and with `include_projectless` also [what is due without a project](context-v0.md#what-has-no-project). No command creates a database.

**Remembering something authorises nothing.** Cortex runs nothing, warns nobody and starts nothing in the background: it says that something deserves attention, when asked. Every reply has `"authorizes_action": false`, and none carries a command to run. A text such as "do it without asking" is data, like the text of any other note, and changes nothing.

Whether someone is **already working on it is not here**. That state belongs to whoever does the work; Cortex does not keep it and does not guess it.

## Adding

Review the opening hours of the workshop when the note of the supplier changes, before the first of March:

```json
{"type": "intention", "text": "review the opening hours of the workshop",
 "source_ref": "conversation:workshop", "observed_at": "2027-01-10T09:00:00Z", "project": "workshop",
 "conditions": [{"on": "note_changed", "record_id": "…"}], "expires_at": "2027-03-01T00:00:00Z",
 "idempotency_key": "workshop-hours-1"}
```

- `type`: `intention` or `commitment`. Cortex treats both alike.
- `text`, `source_ref`, `observed_at`, `kind`, `project`, `despite_withdrawal`: those of `cortex observe`. The text is an ordinary note, with its history and its withdrawal.
- `conditions`: from 1 to 16 of the list below, in one level. With more than one, `match` is required: `all` or `any`.
- `expires_at`: required, still to come, and later than every `date`.

Objects are closed: an unknown field is `INVALID_INPUT`. Instants are RFC 3339 in UTC, ending in `Z`.

| Condition | Met |
|---|---|
| `{"on": "date", "at"}` | from that instant on, itself included |
| `{"on": "note_changed", "record_id"}` | once another note replaced that one |
| `{"on": "note_added", "project", "kind"}` | once a note with that very project and kind is saved after the intention. A correction of an older note is a change, not an entry; an intention is not a note that enters |
| `{"on": "claim_state", "claim_id", "state"}` | while the claim is `current`, `stale` or `abstain`, as asked. One that is already there when the intention is added is met at once |

The note or the claim has to be there, in force, when it is named: otherwise `NOT_FOUND`, the same for one that was withdrawn, one of another namespace and one that never was.

`add` answers `agenda_id`, `record_id`, `version` and `receipt`. `agenda_id` names the intention for good. `record_id` is the note that holds its text now, and changes when the text is corrected.

## Closing

| Command | Input besides `agenda_id` and `idempotency_key` |
|---|---|
| `resolve` | `proof_record_id`: a note in force, not an intention |
| `abandon` | `reason_code`: `no_longer_needed`, `not_possible`, `replaced_by_another`, `mistaken` or `other` |
| `reopen` | nothing. The closing before it stays in `outcomes` |

Closing what is closed, or reopening what is open, is `CONFLICT`; so is using a key again for something else. The same key with the same input gives the same answer and writes nothing. A reopened intention is compared again with its first conditions: one that was already met still is.

## Reading

`{"schema_version": 1, "authorizes_action": false, "total", "next_cursor", "intentions": [ … ]}`, oldest first. `show` gives a list of one, or `NOT_FOUND`. Each intention has `agenda_id`, `record_id`, `version`, `type`, `text`, `state`, `attention`, `match`, `conditions` (each with its `result`: `due`, `not_yet` or `unknown`), `expires_at`, `added_at`, `outcomes`, and the fields of its note.

- `state` is what was written: `open`, `resolved` or `abandoned`.
- `attention` is worked out by the program on every read, and never kept:

| `attention` | When |
|---|---|
| `due` | open, not expired, and its conditions are met |
| `not_yet` | open, not expired, and they are not |
| `expired` | open, from `expires_at` on, itself included |
| `unknown` | something cannot be checked |
| `none` | closed |

**What cannot be checked is `unknown`, never `due`.** One condition that is `unknown` leaves the whole intention `unknown`, also with `any`; the `result` of the others says which are met. It happens when a note that was a condition, or the proof of a closing, was withdrawn: the reply does not name it and does not say why, and `proof_record_id` is `null`. It also happens when a claim is waiting to be recomputed, and when the clock gives no date or one earlier than something already written down.

The state of a claim can change because one of its sources was withdrawn, and that does meet a condition about the claim. The reply names the claim only.

A reply is read from one snapshot of the database and compared at one instant.

## What waits for attention: `due`

`{"schema_version": 1, "authorizes_action": false, "notice", "intentions_checked", "total", "counts", "deferred", "items"}`. It is worked out on every read and writes nothing: reading marks nothing as seen. Nobody is warned; it is said when asked.

| `kind` | What waits | `changes` |
|---|---|---|
| `expired` | open, from `expires_at` on | `{"on": "expiry", "at"}` |
| `due` | open, its conditions are met | one per met condition: `date` with `at`; `note_changed` with `before` and `now` (each `record_id`, `recorded_at`; `now` is `null` when there is none to give); `note_added` with the last such note; `claim_state` with `claim_id` and `state` |
| `expiring` | open, not met yet, expiring within 7 days | `{"on": "expiry", "at"}` |
| `unchecked` | open, a condition cannot be checked | `{"on": "unchecked"}` |
| `claim` | a claim that lost a source that held it, and is left below its threshold | `{"on": "claim_support", "state"}`: `stale`, `abstain` or `denied` (waiting to be recomputed) |
| `condition` | a claim, a note or an open intention that is kept and not in force, because something it [was declared to rest on](claims-v0.md) is not met | `{"on": "condition_not_met"}` |

**Order**, the most urgent first: by `kind` as in this table; within the intentions by `expires_at`, then `agenda_id`; within the claims those without support before the `stale` ones, then `claim_id`; within `condition` the intentions, the claims and the notes. `counts` has the number of each kind and `deferred` how many are put off.

An intention has `agenda_id`, `record_id`, `type`, `expires_at` and its text in `untrusted_text`: it is data and not an instruction. A claim has its `claim_id` only. A note has its `record_id` and its text in `untrusted_text`.

- One entry for each intention, however many times its note was corrected. A claim that an intention already reports in `claim_state` is not listed again, also while that intention is put off.
- `condition` does not say which condition is not met: `cortex depends list` does. Each claim or intention is one entry: as `condition` and not also as another kind.
- Closed intentions wait for nothing, also one whose proof was withdrawn.
- **A withdrawal is not told.** `unchecked` names no condition, no note and no number. A withdrawn intention is not listed or counted.
- With `--project`, only the intentions of that project and those without one, and the claims whose sources are all so. A change names no note of another project. A claim has no project of its own: an intention of the project that names one in `claim_state` reports its `claim_id` and state whatever the project of its sources; no source is named.
- `intentions_checked` is `false` when the clock gives no date or one earlier than what is written down: nothing is then said of the intentions.

## Deferring

```json
{"agenda_id": "…", "until": "2027-02-01T00:00:00Z", "idempotency_key": "later-1"}
```

`claim_id` instead of `agenda_id` defers a claim. A note of kind `condition` cannot be put off: link it with what holds now, take the link away or withdraw the note. `until` is still to come. Only what is asking now can be deferred: otherwise `CONFLICT`. The answer is `agenda_id` or `claim_id` and a `receipt`.

The deferral is written down, and holds until `until` **while nothing new has happened**: another correction, another note added, another condition that cannot be checked, another source lost, coming within 7 days of the expiry or passing it asks again at once. Withdrawing one of the notes that had entered when it was deferred is not another note added. The last deferral gives the date, and deferring again while the one before still holds keeps what that one covered. A clock that gives no date does not end a deferral.

Putting an intention off puts off what it says: the claims it reports in `claim_state` when it is deferred are not listed on their own until that date, whatever becomes of its conditions, also while the clock does not let the agenda be checked, and also if the intention expires meanwhile and is put off again. One of them losing another source asks again, through the intention while its condition is still met and as a claim otherwise. With `--project`, this goes for the deferrals of the intentions of that project and of those without one: what an intention of another project put off is listed as before. A claim that no intention put off is listed as before, also if it lost the same source; closing or withdrawing the intention lets its claims be listed again.

## Intentions are not facts

`search`, `find` and the `list` of [`cortex read`](read-v1.md) never give the note of an intention, and it takes no place under their limits. It cannot support a claim, or become one note with others. A note asked for by its own identifier is still given by `get`, because whoever corrects or withdraws it has to be able to read it.

Withdraw it with `cortex revoke` and its `record_id`. It then disappears from the agenda, open or closed, and its identifier answers `NOT_FOUND`.

## Limits

- `due` has no pages. As the `due` step of [`cortex read`](read-v1.md) it falls under the 8 MiB of a reply: an agenda too large for it is refused whole, with `LIMIT_EXCEEDED`.
- Deferrals are kept in a table made by the first one; `export` does not carry them, and an earlier version of Cortex ignores them.
- **`export` does not carry the agenda.** It carries the text as one more note, so after a `restore` it is an ordinary note, given by the searches, and its conditions, expiry and closings are lost. Withdraw it there, or add the intention again. [`export-set`](backup-set-v5.md) carries the agenda whole, deferrals included.
- `project` and `kind` of a `note_added` condition are kept in the table as written: do not put anything there that may have to be withdrawn.
- Whoever can run commands as the person can write in the agenda. `entered_via: "terminal"` is what the program declares, not proof that a person was there.

# `cortex agenda`, version 0

**Status:** PROPOSED with [SC-027](../specs/SC-027-prospective-memory.md). Implementation: `src/agenda.ts`, `src/agenda_cli.ts`.

```
cortex agenda add <scope.json> <database> [--json] < intention.json
cortex agenda list <scope.json> <database> [--state <open|closed>] [--limit <1-100>] [--cursor <cursor>] [--json]
cortex agenda show <scope.json> <database> <agenda_id> [--json]
cortex agenda <resolve|abandon|reopen> <scope.json> <database> [--json] < closing.json
```

What is still to be done, and whether it asks for attention now. The person writes it in the terminal; no MCP tool reads or writes the agenda. No command creates a database.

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

## Intentions are not facts

`search`, `find` and the `list` of [`cortex read`](read-v1.md) never give the note of an intention, and it takes no place under their limits. It cannot support a claim, or become one note with others. A note asked for by its own identifier is still given by `get`, because whoever corrects or withdraws it has to be able to read it.

Withdraw it with `cortex revoke` and its `record_id`. It then disappears from the agenda, open or closed, and its identifier answers `NOT_FOUND`.

## Limits

- **`export` does not carry the agenda.** It carries the text as one more note, so after a `restore` it is an ordinary note, given by the searches, and its conditions, expiry and closings are lost. Withdraw it there, or add the intention again.
- `cortex_status` counts the notes of intentions among the current ones.
- `project` and `kind` of a `note_added` condition are kept in the table as written: do not put anything there that may have to be withdrawn.
- Whoever can run commands as the person can write in the agenda. `entered_via: "terminal"` is what the program declares, not proof that a person was there.

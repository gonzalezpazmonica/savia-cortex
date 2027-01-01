# Check that the memory is sound

```sh
npm run cortex -- check <scope.json> <database>
```

It reads the database and answers in JSON: whether it is sound and, if not, each problem with a code, the identifier of the note and what to do. It never prints the text of a note or a path, takes no input and changes nothing.

```json
{"healthy":false,"notes":12,"problem_count":1,"problems":[{"code":"NOTE_DATE_INVALID","record_id":"…","action":"…"}]}
```

The exit status is 0 when it is sound and 1 when it is not, or when the check could not run (then the error is one line on standard error, as with any command).

## When to run it

- Before a copy (`cortex export`): one invalid note makes the copy of the whole namespace fail, and this says which one.
- After a power cut or a full disk.
- When a note you know you saved does not come up in `search` or `find`.

No other command runs it. On 4000 invented notes a check took 2 to 4 seconds and a repair 3 to 8 seconds, on a very busy machine (load 40 to 50 on 12 cores; [measures](../measurements/2026-12-28-tanda-m.md)).

## Repairing the indexes

```sh
npm run cortex -- check <scope.json> <database> --repair-index
```

It builds the two search indexes of the namespace again from the notes, then checks again. It does not touch notes, receipts or the withdrawal ledger: it compares them before and after, in the same transaction, and keeps the rebuild only if they are the same. On an old database that lacks the tables of claims, it first creates them empty, as any command that writes does. It never deletes a note. Problems it cannot repair stay in the list, and on a damaged file it writes nothing.

A repair holds the write lock while it runs. Another write waits 10 seconds and then fails as busy, so run it when nothing else is saving.

## Codes

| Code | What it means |
|---|---|
| `DATABASE_DAMAGED` | The file is cut, damaged or not a database. Recover from the latest export. |
| `INTERRUPTED_WRITE` | A write was cut and is not undone yet. `--repair-index`, or any command that writes, undoes it. |
| `LIVE_NOTE_WITHOUT_TEXT` | A current note has no text. It can be retired with `cortex revoke` and saved again. |
| `RETIRED_NOTE_WITH_TEXT` | A retired note still has its text in the file. It is not served. |
| `NOTE_VERSION_IMPOSSIBLE`, `NOTE_DATE_INVALID`, `NOTE_INVALID` | A note breaks a rule of the copy. |
| `RECEIPT_UNREADABLE` | A stored receipt is not JSON. |
| `LINK_MISSING` | A condition, a source, an intention, an inquiry, a note set aside or a union speaks of something that is not in the database. A copy in parts of it cannot be brought back. |
| `UNION_SENTENCES_WRONG` | A note that joined others does not say rightly where each sentence came from. Read it before you trust that a withdrawal reaches it. |
| `VALIDITY_INVALID` | Where a note holds, or what it may be used for ([SC-036](../specs/SC-036-conditions-of-use.md)), is not well formed. The note cannot be read and a copy in parts stops at it. With its text at hand, withdraw it and save it again. |
| `REVIEW_DATE_INVALID` | The review date of a note is not a day. A copy in parts stops at it. |
| `CONTROL_QUESTION_INVALID` | A control question is not well formed, so it is not asked. A copy in parts stops at it. |
| `CRITERION_INVALID` | A criterion is not as it was approved, so it does not act. |
| `LITERAL_INDEX_ENTRY_MISSING`, `LITERAL_INDEX_ENTRY_EXTRA` | The index of `search` lacks a note or lists too much. |
| `RELEVANCE_INDEX_ENTRY_MISSING`, `..._EXTRA`, `..._DIFFERENT`, `RELEVANCE_INDEX_OUT_OF_DATE` | The same for the index of `find`. |
| `INDEX_DAMAGED` | An index cannot be read. If it is one of another namespace, the action says so: repair with the `scope.json` of that namespace. |
| `NAMESPACE_NUMBER_IMPOSSIBLE` | The internal number of the namespace was changed outside Cortex. Its indexes are neither compared nor repaired; recover from the latest export. |

`record_id` is null when the problem is not of one note, or when the identifier itself is broken. The list stops at 1000 problems; `problem_count` says how many there are.

## What it does not see

- **A text that was changed and is still valid.** Cortex cannot tell it from the text you approved. An edit made outside Cortex may show up as `RELEVANCE_INDEX_ENTRY_DIFFERENT`, and repairing then makes the index agree with the changed text: read the note first.
- The words inside the index of `search`: it checks which notes that index lists, not what it holds of each. If something is still missing from `search` and the check is clean, run `--repair-index`.
- Other namespaces: notes and indexes are those of the scope. Only the quick check of SQLite covers the whole file.
- Whether the namespace fits in a copy (`cortex status` says that), or whether your copies can be restored.
- Whether `find` can answer at all. If a tool outside Cortex gave a note an internal row number (`rowid`) past 2^53, the check can be clean after a repair while `find` still answers `UNAVAILABLE`; `search` and `export` work. A note saved after that can be missing from both indexes until the next repair, which the check does say. With some such numbers (2^53 is one) saving a note can fail too, with `UNAVAILABLE`, while the check stays clean.

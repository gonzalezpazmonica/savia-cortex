# Outcome episodes (contract v0)

**Status:** proposed; names and shapes are not frozen. It describes [SC-026](../specs/SC-026-outcome-episodes.md).

An episode says what happened when something was done. It is not knowledge: no search, read, export, start-up or MCP tool uses it. Only `cortex episodes` reads or writes it, and nothing records one on its own.

## Commands

```text
cortex episodes record <scope.json> <database> <episode-file>            # the episode as JSON on standard input
cortex episodes list <scope.json> <database> <episode-file>
cortex episodes show <scope.json> <database> <episode-file> <episode_id>
cortex episodes forget <scope.json> <database> <episode-file> <episode_id>
```

Each prints one JSON object with `schema_version` 1. `record` gives `episode_id` and `basis`; `list` gives `episodes`, oldest first, those of the scope's principal and namespace; `show` gives `episode`; `forget` gives `forgotten`.

## Fields

The input is closed: any other key is `INVALID_INPUT`. A field not given is kept and shown as `unknown`.

| Field | Value | Ceiling |
|---|---|---|
| `idempotency_key` | required, not shown back | 256 bytes |
| `intent` | what was wanted | 280 bytes |
| `reporter` | who tells it | 128 bytes |
| `observed` | what was seen | 280 bytes |
| `evidence` | list of `{"kind":"exit_code","code":0}`, `{"kind":"file","name":"…","sha256":"<64 hex>"}` or `{"kind":"run","id":"…"}` | 5 items; name 200, id 128 bytes |
| `verdict` | `good`, `bad`, `partial` or `unknown` | |
| `uncertainty` | what is not known | 280 bytes |
| `date` | UTC instant, as `observed_at` of a note | |
| `project` | as the project of a note | 128 bytes |
| `notes` | list of `{"record_id":"…","version":1}`; the note must exist in the namespace | 10 items; version 1 or 2, kept as given and not checked against the note |

The input is at most 64 KiB and a file holds at most 100 episodes, of all its scopes. A full file refuses with `LIMIT_EXCEEDED` (`EPISODES_FULL`) and deletes nothing to make room.

## Observed and told

`basis` is set by Cortex and cannot be given. It is `observed` only when the episode names at least one proof in `evidence`; otherwise it is `told`, the account of the reporter, whatever its words say. Cortex does not open a proof, follow an address or check a fingerprint: `observed` means that a proof was named, not that it was verified.

## Keys and cuts

The same key with the same fields, under the same principal and namespace, gives the same receipt and keeps one episode, also from two processes at once. The same key with other fields is `CONFLICT`. An episode is written in one transaction. `forget` also forgets the key: recording it again makes a new episode.

## The file

A SQLite file of its own, mode 0600, created only by `record`, bound to the path of the database it was first used with (`EPISODE_STORE_MISMATCH` for another one). The main database is only opened read-only. A main database, a proposal store, an empty file, a symbolic link or any other file is refused and left as it was. A path ending in `-wal`, `-shm` or `-journal` is refused (`INVALID_INPUT`): SQLite deletes what it finds under those names beside a database. A `record` that is refused creates no file.

## Withdrawn text

- `record` refuses with `WITHDRAWN_BEFORE` an episode that names a withdrawn note (with `record_ids`) or holds a withdrawn text in the key, `intent`, `reporter`, `observed`, `uncertainty`, `project` or the name or id of a proof (naming the field, never the text). There is no option to skip this.
- When a note is withdrawn later, the episodes that name it or hold its text are no longer shown by `list` or `show` from the next command on. The next `record` or `forget` deletes them from the file, in every namespace, and rewrites the file, also when it is then refused (a withdrawn text or note, a key conflict, a full file, nothing to forget). One whose fields are not valid opens no file and deletes nothing. Until then their bytes are still in it. A command warns about the notes of its own namespace only. Copies of the file made by hand are not touched.
- A corrected note is not withdrawn: episodes that name it or quote its old text stay, until that note or its successor is withdrawn.
- Without the key that made the marks, `list`, `show` and `record` fail closed (`WITHDRAWAL_KEY_MISSING` and the like). `forget` still deletes what it is asked to.

### What is not recognised

The text is recognised by the marks of [SC-014](../specs/SC-014-withdrawn-content-seen-again.md), which match a whole text, ignoring case and runs of white space. Inside a field it is found between any two places that are not inside a word, so also glued to another by punctuation or an emoji: `logs/text`, `text.log`, `said:text`. Letters and digits make a word, with the accents and other marks that follow them; an emoji does not, nor its variation selector or a keycap. An episode that names the note by `record_id` is found whatever it says. A text alone is **not** recognised when it is a paraphrase or a translation, only part of the withdrawn note, the note with a word, accent or punctuation mark changed (including a final full stop left out), the note with its spaces replaced by another character (`_`, `-`) or with invisible characters inside it, the note glued to other letters or digits (as in an encoded address, `a%20text`), split between two fields, withdrawn in another namespace, or withdrawn while there was no key to mark it. Name the notes used.

## Cost

While the memory holds no withdrawals the text check is free. Otherwise it asks for every stretch of words of every field: a file of 100 episodes with all three long fields full of ordinary prose takes some seconds, up to some tens on a busy machine, of processor time per command. The worst case is fields that are mostly punctuation or single letters, which have the most places to cut: some minutes. A write does this before it locks the episode file, so it does not make other writes wait.

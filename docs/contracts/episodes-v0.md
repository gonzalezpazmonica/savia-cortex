# Outcome episodes (contract v0)

**Status:** proposed; names and shapes are not frozen. It describes [SC-026](../specs/SC-026-outcome-episodes.md) and, for the operation, the method and the class of the result, its [annex A1](../specs/SC-026-A1-operation-method.md).

An episode says what happened when something was done. It is not knowledge: no search, read, export or start-up uses it, and over MCP it is only seen on the card of a lesson in the [tidy tray](tidy-v0.md#candidate-lessons). Only `cortex episodes` records one, and nothing does it on its own; `cortex lessons` and the [tidy tray](tidy-v0.md#candidate-lessons) read them.

## Commands

```text
cortex episodes record <scope.json> <database> <episode-file>            # the episode as JSON on standard input
cortex episodes list <scope.json> <database> <episode-file>
cortex episodes show <scope.json> <database> <episode-file> <episode_id>
cortex episodes forget <scope.json> <database> <episode-file> <episode_id>
```

Each prints one JSON object with `schema_version` 1. `record` gives `episode_id` and `basis`; `list` gives `episodes`, oldest first, those of the scope's principal and namespace; `show` gives `episode`; `forget` gives `forgotten`.

## Fields

The input is closed: any other key is `INVALID_INPUT`. A field of this table not given is kept and shown as `unknown`; those of [operation and method](#operation-method-and-class-of-result) are not shown at all.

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

## Operation, method and class of result

All optional. Who runs something by a method can say which; Cortex keeps it and gives it back. It resolves them against nothing, gives no permission and chooses no method.

| Field | Value | Ceiling |
|---|---|---|
| `operation_id` | the operation that was run | 128 bytes |
| `step_id` | the step inside it; needs `operation_id` | 128 bytes |
| `method_id` | the method used | 128 bytes |
| `method_edition` | the edition of the method that actually ran; needs `method_id` | 128 bytes |
| `result_class` | `method_failure` (the method was wrong), `environment_block` (it could not be run), `execution_failure` (it was run badly) or `unknown` (not known which); not with the verdict `good` | of the list |

An identifier is opaque: ASCII letters, digits and `. _ : / @ + -`, starting with a letter or a digit, so it holds no sentence. The word `unknown`, in any capitals, is refused as an identifier: what is not known is left out. A breach of any of these rules is `INVALID_INPUT` and nothing is written.

An episode without these fields is kept and read byte for byte as before them. `environment_block` is no failure of the method: it is no case in any count, and it decides nothing, whatever its verdict.

## Observed and told

`basis` is set by Cortex and cannot be given. It is `observed` only when the episode names at least one proof in `evidence`; otherwise it is `told`, the account of the reporter, whatever its words say. Cortex does not open a proof, follow an address or check a fingerprint: `observed` means that a proof was named, not that it was verified.

## Keys and cuts

The same key with the same fields, under the same principal and namespace, gives the same receipt and keeps one episode, also from two processes at once. The same key with other fields is `CONFLICT`. An episode is written in one transaction. `forget` also forgets the key: recording it again makes a new episode.

## The file

A SQLite file of its own, mode 0600, created only by `record`, bound to the path of the database it was first used with (`EPISODE_STORE_MISMATCH` for another one). The main database is only opened read-only. A main database, a proposal store, an empty file, a symbolic link or any other file is refused and left as it was. A path ending in `-wal`, `-shm` or `-journal` is refused (`INVALID_INPUT`): SQLite deletes what it finds under those names beside a database. A `record` that is refused creates no file.

### Version of the file

The first episode with any of those five fields raises the number of the file (`user_version`) to 1, in the same transaction; a file without them keeps 0 and is not touched. A file with a greater number is of a later Cortex: every command refuses it (`UNAVAILABLE`, `EPISODE_STORE_NEWER`) and leaves it as it was.

A Cortex from before these fields does not look at the number. It opens the file, lists the episodes without the fields and never rewrites one; recording with the key of an episode that has them, without them, is `CONFLICT`. It does not know that a blocked environment is no failure, so its `lessons look` counts it as one by intent, and it does not look for withdrawn text in the four identifiers, so an episode that holds one only there stays in the file, unshown by it, until a newer Cortex writes.

## Withdrawn text

- `record` refuses with `WITHDRAWN_BEFORE` an episode that names a withdrawn note (with `record_ids`) or holds a withdrawn text in the key, `intent`, `reporter`, `observed`, `uncertainty`, `project`, `operation_id`, `step_id`, `method_id`, `method_edition` or the name or id of a proof (naming the field, never the text). There is no option to skip this.
- When a note is withdrawn later, the episodes that name it or hold its text are no longer shown by `list` or `show` from the next command on. The next `record` or `forget` deletes them from the file, in every namespace, and rewrites the file, also when it is then refused (a withdrawn text or note, a key conflict, a full file, nothing to forget). One whose fields are not valid opens no file and deletes nothing. Until then their bytes are still in it. A command warns about the notes of its own namespace only. Copies of the file made by hand are not touched.
- A corrected note is not withdrawn: episodes that name it or quote its old text stay, until that note or its successor is withdrawn.
- Without the key that made the marks, `list`, `show` and `record` fail closed (`WITHDRAWAL_KEY_MISSING` and the like). `forget` still deletes what it is asked to.

### What is not recognised

The text is recognised by the marks of [SC-014](../specs/SC-014-withdrawn-content-seen-again.md), which match a whole text, ignoring case and runs of white space. Inside a field it is found between any two places that are not inside a word, so also glued to another by punctuation or an emoji: `logs/text`, `text.log`, `said:text`. Letters and digits make a word, with the accents and other marks that follow them; an emoji does not, nor its variation selector or a keycap. An episode that names the note by `record_id` is found whatever it says. A text alone is **not** recognised when it is a paraphrase or a translation, only part of the withdrawn note, the note with a word, accent or punctuation mark changed (including a final full stop left out), the note with its spaces replaced by another character (`_`, `-`) or with invisible characters inside it, the note glued to other letters or digits (as in an encoded address, `a%20text`), split between two fields, withdrawn in another namespace, or withdrawn while there was no key to mark it. Name the notes used.

## Candidate lessons

A lesson says what to do about what happened. It is proposed, waits in the [tidy tray](tidy-v0.md#candidate-lessons) and is used to answer only after a person's yes. Cortex says what repeats; the sentences are written by the person or their assistant. No model is called.

```text
cortex lessons look    <scope.json> <database> <proposal-store> <episode-file> [--min <n>] [--json]
cortex lessons propose <scope.json> <database> <proposal-store> <episode-file> [--json] < lessons.json
cortex ordenar ver     <scope.json> <database> <proposal-store> lesson
```

**`look`** groups the episodes of the same intent (whatever its spaces, capitals and accents) and project whose verdict is `bad`, and gives in `repeated` those with `--min` cases or more (3 if not said, from 2 to 100), with the episodes that ended otherwise. It writes no lesson. Episodes without an intent are not grouped by intent, and a blocked environment is not in `bad`: it is listed with those that decide nothing. Only cases with a proof count; accounts (`told`) are counted apart, and `short_of_proof` says how many groups get there only with them. `answered` says how many the person has already answered with no new case since: a group is answered only when each of its episodes was on a card whose lesson was about it. Two episodes with the same file fingerprint or run id are one case. An exit code names no run: when one of the two has nothing else, the same code on the same date, or without a date, is one case. Without a proposal store it looks all the same.

**By operation.** The `bad` episodes with the same `operation_id`, `result_class` and project are a group too, whatever the words of their intent, with the same minimum. `environment_block` makes no group, nor does an episode without a class. The method is not part of the group: each episode says its own. These groups are in `repeated_operations`, which is only there when there is one, each with `operation_id`, `result_class`, `project`, `cases`, `told`, `episodes`, `ended_otherwise` (the `good` ones of the operation), `inconclusive` and `waiting` (the proposals of lessons that cite an episode of that operation and class).

**What an answer is about.** One group, known by its whole key: an intent and a project, or an operation, a class of result and a project. It is told by what the lesson cites, not by what else its card showed:

- all of it of one intent: that intent, even if it is also all of one operation and class. A lesson that cites one episode with an intent is one of these;
- not all of one intent, and all of one operation and class: that operation and class;
- neither: each of the intents it cites.

A group is answered only by an answer with its own key, when each of its `bad` episodes was on that card or tells the same proof as one of the same key that was. So answering one group leaves the other listed, though they share episodes: to answer a group of an operation, cite episodes of it told in different words. When it cannot be told, it is asked again: if some of the cited episodes are gone and what is left is of one intent and of one operation and class, the card answers for neither; if none is left or the lesson is gone, what the card showed answers for its intents only if none of it had an operation.

**Counted once.** Neither an episode nor a proof is counted by an intent and by an operation. The intents go first: what an intent group with cases enough lists or has answered is not counted again. The operation groups are formed with what is left, so an operation with three cases in one intent and two more in other words lists the three and not the other two. A group that gets to the minimum only with accounts takes nothing from the others: last, it is counted, in `answered` or in `short_of_proof`, only if none of its episodes is counted elsewhere. `ended_otherwise` and `inconclusive` are context, not counts: an episode may be in them in two groups.

**`propose`** takes from 1 to 10 lessons, each one a card:

```json
{
  "proposed_by": {"model": "example-model"},
  "lessons": [
    {
      "statement": "Empty the cache before publishing the demo site",
      "applies_when": "the build stops at the image step",
      "not_when": "unknown",
      "episodes": ["0d5cbb0e-3c0b-4a86-a25a-1d7f0a3f7f11"]
    }
  ]
}
```

- `proposed_by` is `"person"` or the name of a model, as declared.
- `statement`, `applies_when` and `not_when` are required, of one line and 200 bytes at most. A `when` that is not known is written `"unknown"`; `not known`, `no se conoce`, `no se sabe` and `desconocido`, alone, are taken as the same. A statement that says only that, or that has two sentences or two parts joined by a semicolon, is refused: propose two.
- `episodes` are 1 to 10, all of one project, which is that of the lesson. `project` may be given and must be the same.
- One that is malformed (`INVALID_INPUT`), names an episode that is not there (`NOT_FOUND`) or holds a withdrawn text (`WITHDRAWN_BEFORE`, naming the field) refuses all of them.

Each `outcome` is `added`, `already_waiting`, `already_saved` (a note says it), `answered_before` or `left_out` (50 wait in the tray). A lesson already answered or undone is taken again only if it cites a new case: an episode recorded after the answer, of the same project and of the same intent or operation as those the lesson cites, however it ended, that does not tell the same proof as one of them. A blocked environment is a new case only of a lesson that cites nothing but blocked ones. An older episode, one of something else or one without an intent does not bring it back. If the database was restored from a copy from before a yes, that yes does not count as an answer. The same lesson is the same three sentences and project, whatever their capitals, accents, spaces and final stop; **reworded, it is another one**.

The text lives in the episode file, at most 100 lessons in it, also after the answer, so that it is recognised. A lesson goes when none of its episodes is left, when it holds a withdrawn text, and when it repeats a whole field of an episode that was forgotten or withdrawn and that none of the others has; of the four identifiers, those with neither three letters in a row nor six characters do not count for this, so that a lesson that says `2` does not go with the edition `2`. It is not shown from the next read on, and its bytes go with `forget` or the next write. To delete the text of one, forget its episodes.

A lesson is data. It gives no permission and changes no setting, criterion or limit, whatever it says.

## Cost

While the memory holds no withdrawals the text check is free. Otherwise it asks for every stretch of words of every field: a file of 100 episodes with all three long fields full of ordinary prose takes some seconds, up to some tens on a busy machine, of processor time per command. The worst case is fields that are mostly punctuation or single letters, which have the most places to cut: some minutes. A write does this before it locks the episode file, so it does not make other writes wait.

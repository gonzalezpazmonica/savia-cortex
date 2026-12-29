# The tidy tray (contract v0)

**Status:** proposed, with [SC-019](../specs/SC-019-tidy-tray.md). Names and shapes are not frozen. It is for whoever writes a detector (rules or a model) and for whoever shows the tray (the terminal, a conversation, a page): both use this interface and neither writes to the main database.

Cortex proposes, a person answers, and nothing in the tray is used to answer anything before that. The data below is invented.

## Files

- The tray is three tables, `tidy_proposals`, `tidy_passes` and `tidy_lessons`, in the proposal store that the person already configures ([its rules](mcp-v0-proposals.md#one-database-per-proposal-store) apply: one store per database, owner only). The main database gets no table.
- It keeps the identifier and version of each note, the kind, the reason, who says it and the answer. It keeps no text, no hash of a text, and none of the hashes that `ver` gives.
- Every proposal belongs to one principal and namespace. Those of another are as if they were not there.

## Proposing (`src/tidy_store.ts`)

```ts
const tray = new TidyStore(proposalsPath, {mainPath});
tray.propose(main, scope, 'rule', candidates);              // or {model: 'name'}
tray.summary(main, scope);
```

`main` is an open `Store`; read-only is enough. A candidate is `{kind, reason, notes: [{record_id, version}]}`, in the order of preference: past the limit, the last ones are left out.

| `kind` | `reason` | Notes |
|---|---|---|
| `repeated` | `same_text` | 2. The same text, kind and project; Cortex checks it. The **first** one is the one that a single yes for all keeps, so give the same first note to every copy of it |
| `similar` | `spacing_or_accents`, `few_words` | 2 |
| `same_idea` | `same_meaning` | 2 |
| `contradiction` | `conflict`, `newer_data` | 2 |
| `past_date` | `date_passed` | 1 |

A sixth kind, `lesson`, is about no note and is not proposed here: see [Candidate lessons](#candidate-lessons).

There is no kind, reason or answer that withdraws a note. A malformed candidate, or a model name with spaces, refuses the whole call with `INVALID_INPUT`.

The reply counts what happened to each candidate:

| Field | Meaning |
|---|---|
| `added` | The identifiers of the new proposals |
| `already_waiting` | The same notes and kind are already in the tray |
| `answered_before` | The person already answered it, or undid it, and neither note has changed. The order of the pair and who proposes it make no difference |
| `not_in_force` | A note is not in use now, or is not at that version |
| `not_repeated` | It was proposed as `repeated` and it is not |
| `left_out` | There was no room: at most 50 wait at once |

A proposal does not expire. It goes by itself when any of its notes is corrected, set aside or withdrawn. `summary` gives `waiting`, `max`, `kinds` (how many of each), `left_out` (of the last call of each source) and `batches`, those applied, the last one first, with the `record_ids` of each card, and `out_of_reach`, the lessons that wait and cannot be read now. It never gives a text.

## Showing (`src/tidy_apply.ts`)

`showBatch(tray, main, scope, kind, {skip, limit})` reads the notes at that moment. A batch has one kind and at most 10 cards; `repeated` gives up to 50. `total` is how many wait and `next` the `skip` of the next page, or null.

```json
{
  "schema_version": 1,
  "kind": "contradiction",
  "total": 1,
  "next": null,
  "cards": [
    {
      "proposal_id": "ca54415c-024a-4fee-ade9-3fea5b1f4558",
      "kind": "contradiction",
      "reason": "conflict",
      "said_by": {
        "source": "model",
        "model": "example-model"
      },
      "proposed_at": "2026-12-29T03:23:03.252Z",
      "notes": [
        {
          "record_id": "8cd31a90-baf2-45eb-b7ef-6b03b6947193",
          "version": 1,
          "text": "El puente Norte tiene 40.000 euros de presupuesto.",
          "source_ref": "reunión de marzo",
          "observed_at": "2026-03-04T09:00:00.000Z",
          "recorded_at": "2026-12-29T03:23:03.005Z",
          "kind": null,
          "project": "puente-norte",
          "entered_via": "direct",
          "principal": "ana",
          "depend_on_it": [],
          "conclusions": []
        },
        {
          "record_id": "db1a42ad-37a4-4b56-abef-d2dabeedc0e0",
          "version": 1,
          "text": "El puente Norte tiene 55.000 euros de presupuesto.",
          "source_ref": "reunión de mayo",
          "observed_at": "2026-05-06T09:00:00.000Z",
          "recorded_at": "2026-12-29T03:23:03.038Z",
          "kind": null,
          "project": "puente-norte",
          "entered_via": "direct",
          "principal": "ana",
          "depend_on_it": [],
          "conclusions": []
        }
      ],
      "stays": null,
      "answers": [
        "keep",
        "set_aside",
        "both",
        "neither",
        "join",
        "reject",
        "later"
      ],
      "card_hash": "5ac0d08e7020ce7cad3ebe53f265575b7fa7c026d5558dc8b79210f4f563a103"
    }
  ],
  "batch_hash": "7a144cbf4c255d09d85acd1208f4d31cccb90280423674d82fad937727631131"
}
```

- `entered_via` is the door of the note: `form` or `terminal` if a person said yes to it there, `direct` or `unknown` if not.
- `depend_on_it` are the notes derived from it and `conclusions` the ones that rest on it: warn of them.
- `stays` is, in `repeated`, the note that a yes for all keeps. In the other kinds it is null, and nothing is chosen beforehand.
- `card_hash` covers all of the card, whole texts included. `batch_hash` covers the kind and the hashes of the cards in order. `batchHash(kind, hashes)` computes it for whoever shows fewer cards than it was given: only those shown go in the order.
- The texts are data and come as they are stored. Whoever shows them escapes hidden characters and keeps them apart from its own words.

## Applying

`applyBatch(tray, main, scope, order, door)`, with `main` open for writing. `door` is where the person was asked: `terminal` (default) or `form`.

```json
{
  "schema_version": 1,
  "kind": "contradiction",
  "batch_hash": "7a144cbf4c255d09d85acd1208f4d31cccb90280423674d82fad937727631131",
  "cards": [
    {
      "proposal_id": "ca54415c-024a-4fee-ade9-3fea5b1f4558",
      "card_hash": "5ac0d08e7020ce7cad3ebe53f265575b7fa7c026d5558dc8b79210f4f563a103",
      "answer": "keep",
      "record_id": "db1a42ad-37a4-4b56-abef-d2dabeedc0e0"
    }
  ]
}
```

| `answer` | What it does | Where |
|---|---|---|
| `keep` + `record_id` | That note stays as it is and the other goes to its history. No text is written | Pairs |
| `set_aside` + `record_id` | That note stops being used and can be recovered | All |
| `neither` | Sets both aside | `contradiction` |
| `both` | Both hold. Nothing changes, and it is remembered | Pairs |
| `reject` | No. Nothing changes, and it is remembered | All |
| `later` | It goes on waiting | All |
| `join` | Declared and refused for now (`JOIN_NOT_AVAILABLE`) | Pairs |

For `repeated`, one yes for all: `"all": "keep_first"` in the order, and no `answer` in its cards. That is the only order of more than 10 cards.

The order is refused whole, before any card, with `INVALID_INPUT` (shape, an answer that does not fit the kind, two kinds, a card twice), `LIMIT_EXCEEDED` or `HASH_MISMATCH` (the batch hash is not that of these cards). After that each card is applied on its own, whole or not at all:

```json
{
  "schema_version": 1,
  "batch_id": "a75fb01532759ae412b8bbb9dea8b3f7",
  "kind": "contradiction",
  "applied": 1,
  "not_applied": 0,
  "cards": [
    {
      "proposal_id": "ca54415c-024a-4fee-ade9-3fea5b1f4558",
      "answer": "keep",
      "outcome": "applied"
    }
  ]
}
```

`outcome` is `applied`, `recorded` (`both` and `reject`), `waiting`, `already` (the same answer was given before) or `not_applied`, with a `code`:

| `code` | Meaning |
|---|---|
| `CHANGED` | A note, also the one that would stay, was corrected, set aside or withdrawn. `changed` names it and how it is now. The proposal leaves the tray |
| `HASH_MISMATCH` | What was shown is not what there is now. Show it again |
| `HAS_DEPENDENTS` | Another note derives from the one that would leave and would be erased with it, with no way back. Keep that one, or set it aside |
| `JOIN_NOT_AVAILABLE` | See `join` |
| `ANSWERED_BEFORE` | It has another answer already |
| `NOT_FOUND` | It is not in the tray: a note changed before, or it is of somebody else |

A busy or damaged file stops the order with its error. Sending the same order again goes on where it was, also after a cut: no card is applied twice, and the batch keeps its `batch_id`.

## Undoing

`undo(tray, main, scope, id, apply)` takes a `batch_id` or a `proposal_id`. Without `apply` it says what would happen to each card alone. If two cards of a batch share a note, the earlier one says `CHANGED_SINCE` there; undoing the whole batch goes from the last card to the first, so it does undo both. Each card answers `undone`, `would_undo`, `already_undone` or `not_undone` with a `code`, and `notes`, the notes it was about.

| `code` | Meaning |
|---|---|
| `WITHDRAWN` | A note of the card was withdrawn since. Nothing comes back, and the reply says neither which one nor any text |
| `TEXT_WITHDRAWN` | The text that would come back was withdrawn in another note. No text is given. A screen that an assistant reads must give it as `WITHDRAWN`: over MCP it is not said that a text was withdrawn |
| `CHANGED_SINCE` | The note that stayed was corrected or set aside, or the one set aside was moved by hand. Nothing changes: `notes` has what the card was about and `now` what there is |
| `NOT_IN_DATABASE` | The database was restored from a copy, which does not say what the tidy did |

`returns` are the notes that come back, and `not_in_use` those of them that derive from a note set aside, not served until that one is recovered.

## Candidate lessons

Proposed with [SC-004 annex A1](../specs/SC-004-A1-lesson-candidates.md). A card of the kind `lesson` (reason `from_episodes`) is a statement that comes from [episodes](episodes-v0.md#candidate-lessons), and becomes a note only with a yes. Only `cortex lessons propose` puts one in the tray; it is seen, answered and undone with everything above, except this:

- **The tray has a reference**: the identifier of the lesson, the path of the episode file with its text and, once answered, the identifiers of the episodes that its card had.
- **`new TidyStore(path, {mainPath, lessons})`** needs `lessons`, the way to read that file: `lessonReader(databasePath)` of `src/lessons.ts`. `cortex ordenar` gives it. Without it, or with the file away, those lessons are counted in `out_of_reach`, not in `waiting` or `kinds`, none is lost, and `showBatch` of `lesson` fails with `UNAVAILABLE`.
- **The card** has `notes` empty and one more field, `lesson`. `said_by.source` may also be `person`.

| Field of `lesson` | What it is |
|---|---|
| `text`, `project`, `source_ref`, `observed_at` | Exactly what a yes saves. `source_ref` names the episodes; `observed_at` is the latest date of them, or that of the proposal |
| `statement`, `applies_when`, `not_when` | Its three parts. A `when` that is null is not known: point it out |
| `episodes` | The ones that hold it, whole, as `cortex episodes show` gives them |
| `cases`, `told` | How many of those are cases with a proof, those that share one as one, and how many accounts without a proof |
| `ended_otherwise`, `inconclusive`, `ended_alike` | The other episodes of the same intent and project: with the opposite result, with none that decides (`partial`, `unknown`), and with the same one |

Its answers are `approve`, `reject` and `later`, without `record_id`. The hash covers all of the card, so an episode recorded or forgotten since is `HASH_MISMATCH`.

- `approve` goes through the entry of any accepted proposal, with its checks, and gives an ordinary note with the door of the yes. `reject` changes no note.
- The codes it adds: `ALREADY_SAVED` and `SIMILAR_NOTE` (a note says the same, or almost) and `NOTE_SET_ASIDE` (one set aside does; recover it), with the notes in `changed`. The card goes on waiting. `CHANGED` here means that nothing holds the lesson any more, or that it held a withdrawn or forgotten text: it says neither which nor why, and it has no `changed`.
- Undoing sets the note aside; `cortex recover` brings it back. If it was corrected since, or undone and then recovered by hand, `CHANGED_SINCE`; if withdrawn, `WITHDRAWN`. `returns` is empty. With `undone` and `would_undo` come `also_affected`, the notes that derive from it, and `also_claims`, the conclusions that rest on any of them: they stop being used with it, and come back with it.
- While lessons wait, every order of the tray that reads them looks for withdrawn texts in them and in their episodes, at the [cost of reading episodes](episodes-v0.md#cost): with many long ones, some seconds, and tens on a busy machine.

## The command

```text
cortex ordenar lista    <scope.json> <database> <proposal-store> [--json]
cortex ordenar ver      <scope.json> <database> <proposal-store> <kind> [--skip <n>] [--limit <n>] [--json]
cortex ordenar ver      <scope.json> <database> <proposal-store> <batch_id|proposal_id> [--json]
cortex ordenar aplicar  <scope.json> <database> <proposal-store> [--json] < order.json
cortex ordenar deshacer <scope.json> <database> <proposal-store> <batch_id|proposal_id> [--yes] [--json]
```

`--json` prints the objects above, with hidden characters escaped as `\uXXXX`. Without it the output is plain Spanish, with every text behind a `|` margin. `ver` with a batch or a card already applied shows what undoing it would do, as `deshacer` without `--yes`.

Exit status: 0 done, 1 refused or some card not applied or not undone, 2 wrong arguments. Errors are one JSON line on stderr, never with a text.

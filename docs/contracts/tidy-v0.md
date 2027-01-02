# The tidy tray (contract v0)

**Status:** proposed, with [SC-019](../specs/SC-019-tidy-tray.md); the model with [SC-023](../specs/SC-023-tidy-with-model.md); joining with [SC-024](../specs/SC-024-verbatim-union.md). Names and shapes are not frozen. It is for whoever writes a detector (rules or a model) and for whoever shows the tray (the terminal, a conversation, a page): both use this interface and neither writes to the main database.

Cortex proposes, a person answers, and nothing in the tray is used to answer anything before that. `search` and `find` only mark a hit that is in a contradiction which waits ([annex A1](../specs/SC-019-A1-pending-contradiction.md)). The data below is invented.

## Files

- The tray is three tables, `tidy_proposals`, `tidy_passes` and `tidy_lessons`, and three small ones for [criteria](../specs/SC-029-criteria.md), in the proposal store that the person already configures ([its rules](mcp-v0-proposals.md#one-database-per-proposal-store) apply: one store per database, owner only). The main database gets one table for [joining](#joining-two-notes-srctidy_unionts), `union_sentences`, and one for the approved criteria, `criteria`.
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
| `union` | `each_adds` | 2, and [which sentences](#joining-two-notes-srctidy_unionts) of them |

One more kind, `lesson`, is about no note and is not proposed here: see [Candidate lessons](#candidate-lessons).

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
| `resolved` | Only if there is any: the new ones that [a criterion of the person](../specs/SC-029-criteria.md) covered. They were applied, are not in `added` and take no room. It needs `main` open for writing; otherwise they wait until the tray is opened |

A proposal does not expire. It goes by itself when any of its notes is corrected, set aside or withdrawn; a contradiction goes only with a withdrawal, and otherwise is not offered until its notes are back ([annex A1](../specs/SC-019-A1-pending-contradiction.md)). `summary` gives `waiting`, `max`, `kinds` (how many of each), `left_out` (of the last call of each source) and `batches`, those applied, the last one first, with the `record_ids` of each card, and `out_of_reach`, the lessons that wait and cannot be read now. It never gives a text.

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
| `join` | Writes one note with the sentences that the card shows, and both go to its history. On any other pair it is refused (`JOIN_NOT_AVAILABLE`) | `union` |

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
| `CHANGED` | A note, also the one that would stay, was corrected, set aside or withdrawn, or no read gives it as in force: its condition is not met, or it is of the agenda. `changed` names it and how it is now. The proposal leaves the tray |
| `HASH_MISMATCH` | What was shown is not what there is now. Show it again |
| `HAS_DEPENDENTS` | Another note derives from the one that would leave and would be erased with it, with no way back. Keep that one, or set it aside |
| `JOIN_NOT_AVAILABLE` | The card does not say with which sentences: only one of kind `union` does. It goes on waiting |
| `NOT_JOINABLE` | Of a `union`: it can no longer be made of its notes, or holds a text withdrawn or set aside since, also as a key or a value of a scope. The proposal leaves the tray |
| `ANSWERED_BEFORE` | It has another answer already |
| `SCOPES_DIFFER` | The notes do not say the same of where they hold or what they may be used for ([SC-036](../specs/SC-036-conditions-of-use.md)): keeping one would lose what the other says. Set one aside, or keep both. It goes on waiting |
| `NOT_FOUND` | It is not in the tray: a note changed before, or it is of somebody else |

A busy or damaged file stops the order with its error. Sending the same order again goes on where it was, also after a cut: no card is applied twice, and the batch keeps its `batch_id`.

## Undoing

`undo(tray, main, scope, id, apply)` takes a `batch_id`, a `proposal_id` or, for all that a criterion did, its `criterion_id`. Without `apply` it says what would happen to each card alone. If two cards of a batch share a note, the earlier one says `CHANGED_SINCE` there; undoing the whole batch goes from the last card to the first, so it does undo both. Each card answers `undone`, `would_undo`, `already_undone` or `not_undone` with a `code`, and `notes`, the notes it was about.

| `code` | Meaning |
|---|---|
| `WITHDRAWN` | A note of the card was withdrawn since. Nothing comes back, and the reply says neither which one nor any text |
| `TEXT_WITHDRAWN` | The text that would come back was withdrawn in another note. No text is given. A screen that an assistant reads must give it as `WITHDRAWN`: over MCP it is not said that a text was withdrawn |
| `CHANGED_SINCE` | The note that stayed was corrected or set aside, or the one set aside was moved by hand. Nothing changes: `notes` has what the card was about and `now` what there is |
| `NOT_IN_DATABASE` | The database was restored from a copy, which does not say what the tidy did |

`returns` are the notes that come back, and `not_in_use` those of them that derive from a note set aside, not served until that one is recovered.

A contradiction that is undone waits again, as a new card with another `proposal_id`.

## Detecting with rules (`src/tidy_rules.ts`)

[SC-020](../specs/SC-020-tidy-rules.md). `searchNotes(tray, main, scope, now)` looks at every note in force, with no model and no network, and proposes into the tray as `rule`. It runs only when it is asked to, and changes no note.

| Proposed | When |
|---|---|
| `repeated` | The same text (after Unicode NFC), kind, project and identity. The first note is the one approved by a person (`form` or `terminal`) and, among equals, the oldest |
| `similar`, `spacing_or_accents` | They differ only in spaces, capitals, accents or a final full stop. «ñ» is a letter, not an accent. Each is set against the oldest only |
| `similar`, `few_words` | One or two words changed, added or taken out, with at least three the same (four when two change). A note is in 5 cards of almost equal ones at most |
| `past_date` | The text gives a limit («hasta el», «vence el», «caduca el», «válido hasta») with day, month and year, and every limit in it is before today. A limit without a year or written any other way (with dots, with a time), or with a negation before it in its sentence, proposes nothing |

- Two notes of different persons or projects, or of an unknown identity, are not proposed: nothing says how they are related. Neither are two of different kinds. Both are counted.
- A note that holds a withdrawn text whole is in no card. One that already waited goes when the rules search again, not before: until then `ver` still shows it, as the reads still serve that note.
- Candidates go in this order: `repeated`, spaces and accents, past dates, a few words (those that may change the sense last).
- Looking again takes out the rules' cards about a copy that no longer is the one that stays, such as when a copy a person approved arrives.

The reply, which `cortex ordenar buscar --json` prints:

```json
{"schema_version": 1, "notes": 5, "compared": 3, "possible": 10, "added": 2, "waiting": 2,
  "kinds": {"repeated": 1, "similar": 0, "same_idea": 0, "contradiction": 0, "past_date": 1},
  "left_out": 0, "apart": 1, "other_kind": 0, "contradictions": "not_searched"}
```

`compared` counts the pairs whose words were read out of the `possible` ones. A pair that is not read cannot be almost equal, so none is lost by it. `apart` are the pairs left for their person or project, `other_kind` those left for their kind.

What a card adds to its notes is not kept: `remarks(card)` works it out when it is shown, as `{says, words?}`: why the first stays, the words that change, a warning when an accent, a negation, a figure or the order of the words changes, and whether both notes name the same source. `words` come from the notes and are data. `ver` prints them; `--json` gives the card without them.

## Asking a model (`src/tidy_model.ts`)

[SC-023](../specs/SC-023-tidy-with-model.md). `prepareSearch(where, scope)` says what would be asked and sends nothing. `searchWithModel(where, scope, yes, signal)` asks, after a yes to that notice, and proposes into the tray as `{model: name}`. `where` is `{configPath, scopePath, database, proposals, without}`. Neither changes a note.

**Which pairs.** `chooseCandidates` (`src/tidy_candidates.ts`) works here, with no model: of the notes in force of each allowed project, each one with its five most alike by the words they share. The likeness only chooses; it is not kept and no proposal says it. Left out:

- the pairs that the rules already put in the tray or that the person answered there, and the copy that would go;
- a note that holds a withdrawn text whole. It is counted in `held_back` and never named;
- for "same idea", pairs of two persons, of an unknown one or of two kinds (`apart`). A contradiction is asked all the same.

**What is asked.** Of each pair, first "same idea" and then, if it was not, "contradiction"; each one only if [the exam](cir-v0.md#the-exam) of that kind was passed. A pair is asked three times in each order and only six times yes is a proposal; the first no ends it. A reply out of its closed format is thrown away.

| Model says | Proposed |
|---|---|
| Same idea | `same_idea`, `same_meaning` |
| Contradiction, of one person and on two days | `contradiction`, `newer_data` |
| Any other contradiction | `contradiction`, `conflict` |

**The notice.** `status` is `NOTICE` with `notes` (whole), `pairs`, `calls` and `estimated_tokens` (at most), the destination and a `fingerprint`; or why there is nothing to ask: `NOT_CONFIGURED`, `NOT_EXAMINED`, `OUTDATED`, `NO_KIND`, `NO_PROJECT`, `TRAY_FULL`, `CAP` or `ALL_COMPARED`. The fingerprint covers [the notice of the way out](egress-v0.md#notice-and-yes) for these notes, the pairs, the questions and the caps, and it is good for one pass. Each call then leaves by the way out on its own, with its last look and its receipt. It stops if the destination changes, and a note that changed or is not in the notice is not sent.

**The reply** has `added`, `asked`, `unusable`, `changed`, `used`, `kinds`, `stopped` and `counts`:

```json
{"possible": 3741, "chosen": 322, "compared": 300, "left": 22, "held_back": 1, "apart": 0}
```

- `stopped` is null or why it ended early: a state of the model, `CAP`, `TRAY_FULL`, `NOTICE_CHANGED` or `OUTCOME_UNKNOWN`. What was proposed stays, and the next pass asks only what is left. The caps of a pass are those of the whole pass.
- A pair answered by the person or by this model is not asked again while its notes do not change. One without a usable answer waits behind those never asked.
- `kinds` says of each question `searched`, `not_passed` or `refused`. It is `refused`, and not asked any more of this model, when the person refused more than half of at least ten: a no, "both hold" and undoing count as refusing.
- A note withdrawn, or found to hold a withdrawn text, while the model answers gets no proposal.

It keeps two more tables in the proposal store: `tidy_asked`, the pairs with a no or without a usable answer, and `tidy_clean`, which notes held no withdrawn text and at which state of the withdrawals. They hold references, never a text nor a hash of one.

**What the card says.** `cardRemarks(tray, main, scope, card)` works it out when it is shown; `ver` prints it and `--json` does not. Of the same idea: which one to keep, and the words that only one has, compared whole: a figure with its signs, an accent or a plural that changes is pointed at; capitals are not. It does not see a change of order nor of most small words, and the card says so. Of a contradiction: the four answers, the two dates as dates, the two persons when they are not one, and, if another waiting note names the same source as one of them, that both are one support. `words` are data.

## Joining two notes (`src/tidy_union.ts`)

[SC-024](../specs/SC-024-verbatim-union.md). A union is a note made only of sentences copied from two others. The model says numbers; the program copies.

**Cutting.** `split(text)` gives the sentences with the spaces that follow them, so that together they are the text byte for byte, and `safe`. It is false when it cannot be told where one ends (an initial, a line that goes on in the next one, or a full stop after what may be a shortened word: a known one, letters that are not built like a whole word of Spanish, a word of one syllable that is not a known whole one, letters stuck to a number, any word before a number in the same line, a short word alone before the stop or a capitalised one of up to four letters, as in «la Fra. Ruiz»), when a quotation or parenthesis would be broken, and for tables and code. Such a note is not joined. Sentences count from 1; 40 at most.

**Proposing.** A candidate of kind `union` adds `sentences: [{record_id, sentence}]`, in the order of the union. The tray keeps those numbers and never what they say. `not_joinable` counts, only when there is any, those refused:

- a number that is not there, is repeated or is out of the order of its note; two sentences that say the same; a note that adds nothing, or that the other says whole;
- two persons, projects or kinds, any of them or the door unknown, a note that others derive from or rest on, or a pair with a contradiction in the tray or refused as one;
- a text withdrawn before, whole or inside, in a note or in the union.

**The card** has `answers` `join`, `reject` and `later`, and `union`, copied from the notes at that moment and covered by `card_hash`:

```json
{
  "text": "El taller abre a las nueve.\nLa llave la tiene Ana.",
  "source_ref": "acta 3 + correo de Eva",
  "observed_at": "2026-12-22T09:00:00.000Z",
  "sentences": [
    {"record_id": "b", "sentence": 1, "text": "El taller abre a las nueve."},
    {"record_id": "a", "sentence": 2, "text": "La llave la tiene Ana."}
  ],
  "lost": [{"record_id": "a", "sentence": 1, "text": "El taller abre a las 9."}],
  "same_source": false,
  "supports": 1
}
```

One sentence goes on each line. `lost` are those that stay out; they go on in the history of their note. `supports` is always 1: a union is one note, and `same_source` says whether its two notes name one source.

**Applying** makes the card again inside the write and compares its hash. The table `union_sentences` of the main database keeps, for each sentence, its note, version and number.

**Copies.** A copy with such a union, or with any [criterion](../specs/SC-029-criteria.md), has version 7: `unions` lists every union of the copy as `{record_id, sentences: [{record_id, version, sentence}]}`, with `sentences` null for one written by hand. A union that the list lacks, or whose sentences do not fit, comes back set aside with the warning `UNION_NOT_CHECKED`; `cortex recover` puts it in use once the person has read it. One that was already history, joined again or corrected, is named in that warning too and is set aside if it comes back; the next copy goes on saying that it was not checked (`sentences: []`). Without the old texts (a copy made without `history`) the notes and the number of sentences are checked, not their words.

**Withdrawing** either note undoes the union ([SC-008 annex A6](../specs/SC-008-A6-undoing-unions.md)): the other one is back whole. **Undoing** the card brings back both and erases the union, which leaves no mark as a withdrawn text. It answers `CHANGED_SINCE` if something rests on the union. If it is cut between the ledger and the database, neither the union nor its notes are served until the same order is sent again, which ends it.

**Asking a model** (`prepareUnions`, `searchUnions`, in `src/tidy_model.ts`): one call for each pair that waits as `same_idea` of that model, which needs the exam of that kind. The notice, caps, receipts and `stopped` are those of [the search](#asking-a-model-srctidy_modelts), with a yes of its own. The reply is `{"code", "sentences": [numbers]}` and nothing else; anything more is thrown away. An empty list is a no and is not asked again while the notes do not change. One more table of the proposal store, `tidy_asked_union`, remembers it.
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
| `cases`, `told` | How many of those are cases with a proof, those that share one as one, and how many accounts without a proof. A blocked environment is neither |
| `blocked` | How many of those are a blocked environment; only there when there is one |
| `ended_otherwise`, `inconclusive`, `ended_alike` | The other episodes of the same project and of the same intent or operation: with the opposite result, with none that decides (`partial`, `unknown`, a blocked environment), and with the same one |

Its answers are `approve`, `reject` and `later`, without `record_id`. The hash covers all of the card, so an episode recorded or forgotten since is `HASH_MISMATCH`.

- `approve` goes through the entry of any accepted proposal, with its checks, and gives an ordinary note with the door of the yes. `reject` changes no note.
- The codes it adds: `ALREADY_SAVED` and `SIMILAR_NOTE` (a note says the same, or almost) and `NOTE_SET_ASIDE` (one set aside does; recover it), with the notes in `changed`. The card goes on waiting. `CHANGED` here means that nothing holds the lesson any more, or that it held a withdrawn or forgotten text: it says neither which nor why, and it has no `changed`.
- Undoing sets the note aside; `cortex recover` brings it back. If it was corrected since, or undone and then recovered by hand, `CHANGED_SINCE`; if withdrawn, `WITHDRAWN`. `returns` is empty. With `undone` and `would_undo` come `also_affected`, the notes that derive from it, and `also_claims`, the conclusions that rest on any of them: they stop being used with it, and come back with it.
- While lessons wait, every order of the tray that reads them looks for withdrawn texts in them and in their episodes, at the [cost of reading episodes](episodes-v0.md#cost): with many long ones, some seconds, and tens on a busy machine.

## The command

```text
cortex ordenar buscar   <scope.json> <database> <proposal-store> [--con-modelo [--unir] [--without <record_id>]... [--huella <fingerprint>]] [--json]
cortex ordenar lista    <scope.json> <database> <proposal-store> [--json]
cortex ordenar ver      <scope.json> <database> <proposal-store> <kind> [--skip <n>] [--limit <n>] [--json]
cortex ordenar ver      <scope.json> <database> <proposal-store> <batch_id|proposal_id> [--json]
cortex ordenar aplicar  <scope.json> <database> <proposal-store> [--json] < order.json
cortex ordenar deshacer <scope.json> <database> <proposal-store> <batch_id|proposal_id|criterion_id> [--yes] [--json]
```

`buscar --con-modelo` searches with the rules and then shows the notice of the model, without sending anything; with `--huella` and its fingerprint it asks. `--json` adds `model` with the objects of that section. With `--unir` it asks which sentences to join instead, and `--json` adds `unions`. When the search also proposes dates written in the notes ([SC-034](../specs/SC-034-review-dates.md)), which wait in the queue of proposals and are not cards, `--json` adds `dates_proposed`, how many. Without `--con-modelo`, `buscar` neither reads the configuration of the model nor calls it.

`--json` prints the objects above, with hidden characters escaped as `\uXXXX`. That of `lista` adds `criteria`: what they resolved since the last time (`resolved`), those that stopped (`stopped`), the cards on which two clash (`clashes`) and how many rules wait for a yes (`suggested`). Without it the output is plain Spanish, with every text behind a `|` margin. `ver` with a batch or a card already applied shows what undoing it would do, as `deshacer` without `--yes`.

Exit status: 0 done, 1 refused, some card not applied or not undone, or a search with the model that ended early, 2 wrong arguments. Errors are one JSON line on stderr, never with a text.

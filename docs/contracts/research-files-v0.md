# `cortex research`, version 0

**Status:** PROPOSED with [SC-028](../specs/SC-028-research-files.md). Implementation: `src/research.ts`, `src/research_cli.ts`.

```
cortex research open <scope.json> <database> [--json] < question.json
cortex research link <scope.json> <database> [--json] < link.json
cortex research reopen <scope.json> <database> [--json] < reopening.json
cortex research list <scope.json> <database> [--limit <1-100>] [--cursor <cursor>] [--json]
cortex research show <scope.json> <database> <research_id> [--max-bytes <2048-131072>] [--json]
```

The file of one inquiry, so that a new session can go on with it without what was said before. It is not another store: a question is a note, a hypothesis and a conclusion are claims, tests, results and refutations are notes, and what is pending is an entry of the [agenda](agenda-v0.md). The tables hold references with their version, role and date, never a text.

The person writes it in the terminal; no MCP tool reads or writes it. No command creates a database. Every reply has `"authorizes_action": false`: a file decides and runs nothing, and what is pending in it is not a permission to do it.

## Writing

Objects are closed, and every write takes an `idempotency_key`. The same key with the same input gives the same answer and writes nothing; for something else it is `CONFLICT`.

| Command | Input besides the key |
|---|---|
| `open` | `question_record_id`: a note in force. One file per question, also after the question is corrected: for a question that has its file it is `CONFLICT`, whichever of its notes is named |
| `link` | `research_id`, `role` and the fields of the role |
| `reopen` | `research_id`, `claim_id` of a refuted hypothesis, `record_id` of the note that reopens it |

| `role` | Fields |
|---|---|
| `hypothesis`, `conclusion` | `claim_id`, or `statement` with optional `support`, `contradiction` and `threshold`, as a claim takes them |
| `test` | `record_id`; optional `about`, the claim of a linked hypothesis |
| `result` | `record_id`, `about`, `says` (`for`, `against` or `unclear`); optional `test`, the note of a linked test |
| `refutation` | `record_id`, `about`; optional `test` |
| `pending` | `agenda_id` |

What is named has to be there and in force, so a note that was corrected is named by the one in force: otherwise `NOT_FOUND`, the same for something withdrawn, of another namespace, or that never was. A note of the agenda is not a fact and is not a test, result or refutation. A `statement` that was withdrawn before is `WITHDRAWN_BEFORE`. A file takes at most 256 links. A link is never rewritten. A link is also `CONFLICT` for what is said under [Reopening](#reopening).

`open` also answers `similar`: up to 5 other files whose question has words like these, found as [`find`](read-v1.md) finds notes, each with `refuted`: `all`, `some` or `none` of its hypotheses. It only says so; the file is opened.

## Reading

`show` answers, from one snapshot: `question`; `hypotheses`, each with `statement`, `status`, `support_state`, `support`, `contradiction`, `results`, `refutations` and `reopenings`; `tests`; `results`; `conclusions`; `pending`; `missing` (`tests_without_result`, `hypotheses_without_result`); `omitted`.

| `status` | When |
|---|---|
| `open` | no refutation linked |
| `refuted` | a refutation stands, with its note beside it |
| `reopened` | each refutation was answered by a note saved after it |
| `review` | the note that refuted is no longer served: the hypothesis does not come back on its own |

`support_state` and `support` are those of the claim, worked out on each read. A claim shows its `statement` as a hypothesis whatever its support; as a `conclusion` only while it is `current`, as the claim itself does.

`results` counts origins, not notes: notes of the same origin are one. An `unclear` result, and an origin that says both, adds to neither side. A test is missing a result while none names it, or a copy of it, as its `test`.

## What is the same

Weighing, linking afterwards and counting ask this in one way. Words are compared with spaces, capitals, accents and punctuation aside, and through corrections: those of every version that was not withdrawn.

| Asked of | The same when they share |
|---|---|
| a note, to know it when it is saved again | the words |
| two tests | the words. Not the source alone: two tests may be written in one notebook |
| origins of what is weighed about a claim: results, refutations, reopenings, what supports it | the words, the source or the group of the claim |

## Reopening

**A refuted hypothesis is only reopened with a proof that had not been weighed before, in whatever order things are written.**

The proof is the note `reopen` names. It has to be in force, and `reopen` is `CONFLICT` if something of it had been weighed before:

- it was saved before the refutations of that hypothesis, or it only corrects a note that was;
- it has the origin of one already weighed for that hypothesis: what was linked about it or supports its claim from before the refutation, what refuted it, and what reopened it before;
- it, or a copy of it, is linked as an `unclear` result about that hypothesis;
- it, or a copy of it, is linked with a `test` that has an earlier result: in a note still served and saved before this one, whenever it is linked. So a test first run after the refutation is not run again until it comes out well, and the first result of a new test reopens whatever later ones are linked.

That is decided in one place, which `link` asks too. A link is `CONFLICT` when with it a reopening would rest on something weighed before, whichever note the link names: the note that reopened linked as an `unclear` result or with a test already run; an earlier run of its test declared afterwards; a note from before the refutation, or a refutation from before the reopening, with its origin.

A result of that test saved after the proof is a later run: it is accepted, linked before or after the reopening, and the reopening stays. A refutation linked after a reopening is accepted: closing does not have to be new, so a copy of the note that refuted refutes again. The exception is a `refutation` that names a `test` and whose note is an earlier run of it, saved before the proof: that declares an earlier run, and is `CONFLICT`; without `test` it is accepted. Give a note that brings something new its own `source_ref`.

For a test run, the proof itself is not an earlier run, nor is a copy of it saved after the refutation, unless that copy, saved before the proof, is linked as `against`. A withdrawn result does not count.

This is about what the commands accept. A correction or a withdrawal afterwards is not refused and does not take a reopening back, also when a corrected note then has the words of the proof. A link that would add to that is `CONFLICT`.

## The cap

`show` writes at most `--max-bytes` (12000 by default). First the texts are shortened, each marked `cut`; then entries are left out, in this order: support, contradiction, results, reopenings, tests, conclusions, missing entries, pending, and last whole hypotheses, so that none is shown without its refutation. `omitted` counts them, only among what would be served.

## Withdrawn and corrected notes

A corrected note is followed to the one in force, and it is still the same note: its source, words and claim group are those of every version that was not withdrawn, and it dates from the first one. A correction that joins notes gives the result once. So a source or words corrected because they were wrong are still weighed. A withdrawn one is not given, named or counted, and what rested on it is worked out again. Withdrawing the question closes the file to reading; nothing else is erased, and a `list --cursor` with its identifier is `INVALID_INPUT`, as with one that never was.

The `statement` of a claim and the group of a source are not notes. On every read they are compared with the withdrawn texts, as a new note is (spaces and capitals aside, the whole text), and one that matches is not given: `statement` and `conclusion` are `null`, and linking that claim by `claim_id` is `NOT_FOUND`. This holds also when the same words were saved again with `despite_withdrawal`. Without the key that makes that comparison, what has to give such a text is refused.

## Limits

- **`export` does not carry the files.** After a `restore` the notes and claims are there as `export` carries them, and the links are lost.
- A claim added by `link` stays if the link is then refused or the command is cut before it; repeating it ends the work.
- A `statement` or group that holds a withdrawn text inside a longer one, or that differs from it in accents or punctuation, is not recognised.
- Origins are compared as written. Two sources that are one in fact, under different names and words, count twice.
- A result linked without its `test` cannot be told apart from the result of a new one: a test run again is not recognised then. Nor is a test written in other words.
- Words leave out symbols as well as punctuation: two tests that differ only in a sign or a `<` are taken for one.

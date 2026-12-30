# SC-035 — Control questions

**Status:** PROPOSED. Code with its tests, not reviewed; no acceptance is claimed. Guide: [control-questions](../guides/control-questions.md).

## What changes

- A person keeps questions, each with the read it is asked with (`search` or `find`), the references of the notes that must come out and, optionally, of those that must not. Making or changing one is a proposal.
- `cortex controles pasar` says which answer the same. Restore, join and schema migration ask them before and after and report the difference; they neither block nor undo.
- New table `control_questions`, schema **11** (shared with SC-032 and SC-034): an older program would copy and join without them.
- The copy in parts has a new optional section, `control_questions`, omitted when there is nothing to put in it. Older copies are read; older programs refuse a copy that has it.
- `--compare-with` on restore, `--controls` on the MCP server.
- Proposing answers the same whether or not a text that came in the call is a held-back one (SC-014 rule 5): such a text is not compared with any stored question or draft. A change that brings no text, of a question whose text is held back, keeps to the notes it expects and does not ask it.

## Why

After a restore or a join nothing said whether what a person relies on still comes out.

## What is lost, and limits

- A database brought to schema 11 cannot be opened by an older program.
- Only the references are compared, among the first 10 notes: a note that changes rank past them reads as missing, and a text altered in place is seen only if the search stops finding it.
- The single-file `export` does not carry the questions.
- A question whose text says something withdrawn is not shown or copied, but stays in the database until deleted.
- Proposing the same thing twice leaves two drafts, each counting towards the 50 that can wait.
- A change that names its question again, without `--espera`, expects everything that comes out now, not what was expected before.
- The yes is given in the terminal only; there is no form in the conversation.
- Asking must not count as use of a note, nor write down an unanswered question, wherever those are counted: the exclusion point is `answersTo` in `src/control.ts`.

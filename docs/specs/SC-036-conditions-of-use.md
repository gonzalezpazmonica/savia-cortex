# SC-036 — A note keeps the conditions under which it holds

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. How to use it: [the guide](../guides/conditions-of-use.md).

## Why

A program that wants to apply a saved rule had to search for its text and could not tell whether the rule was for the case in hand. It now asks about one identifier and gets yes or no.

## What changes

- **Scope.** A note may carry 1 to 8 pairs `key=value` (`origin=A`, `format=v1`). A key is `a-z 0-9 _` starting with a letter, up to 32; a value is `A-Z a-z 0-9 . _ : -`, up to 64, so no sentence fits. The keys themselves are not listed: they belong to whoever writes the rules. Two scopes match only if their pairs are the same ones; there is no partial or similar match.
- **Use.** `project` (only in the project of the note), `person` (in any project) or `shareable`. None means `project`. Cortex stores it and says it; nothing is sent because of it.
- Both are proposed and approved with the note, by terminal and MCP, shown when it is read by identifier, and kept by a correction unless it says otherwise (`null` removes one). Notes that say different things are not merged into one without saying which holds (`SCOPES_DIFFER`). The tidy rules and the criteria of the person propose nothing across two of them; a card that comes from elsewhere shows scope and use in the terminal, and a yes that would keep one of the two is not applied, while the other cards are.
- **The question.** `cortex usable` and `cortex_usable` take an identifier, the expected version, a scope, a project and the use wanted, and answer `usable` and a reason from a closed list: `not_found`, `pending`, `withdrawn`, `corrected`, `set_aside`, `not_a_fact` (the text of an intention), `condition_not_met`, `scope_mismatch`, `use_not_allowed`, `review_date_passed`. No text. A note of another namespace and an absent one are both `not_found`. Worked out at each call; nothing is written.
- **A date that came** ([SC-034](SC-034-review-dates.md)). A read still gives the note, with its notice; the question answers `review_date_passed`, both after «vale hasta» and from the day of «repasar el», until the person gives another date or none. So does a note that rests on one whose day came, directly or through others, unless another of its alternatives still holds it: «only while that one holds» is not known to be so. It is asked last, so a note that is refused for another reason says that one.
- **A link proposed by a program.** `cortex_propose_link` proposes `rests_on` ([SC-007 annex A7](SC-007-A7-logical-dependencies.md)) between two notes. The terminal shows both whole; there is no form for it. Without a yes there is no link. One that a yes would not make (a circle, a note set aside, no room for another condition) is not proposed, and one that became so while it waited says it where it is shown.
- **Withdrawal.** A withdrawn note keeps no scope and no use. A withdrawn text is neither written nor given as a key or a value of a scope; `use` is one of three words of Cortex and holds none of the person. No write takes it: not a note that is saved, not one that replaces or joins others and would keep it (`SCOPE_WITHDRAWN`; a card of the tray is not applied and the others are). Whatever gives a scope gives `(hidden)` in its place: a read, a card, a proposal that is shown, a copy. `(hidden)` fits no question, so the condition stays and nothing meets it. A proposed scope with such a word says in the terminal that a yes will change nothing; over MCP nothing says so. Restoring a copy in parts gives a withdrawn note no scope back, and stops on a word that was withdrawn since, as on any such words, until `--keep` names its note.
- **Copies.** `export-set` carries them in the section `validity`; a copy made before it has none and is read as ever. `export`, the single file, stops with `VALIDITY_NOT_CARRIED` if any note has one. A join stops if the source has one, or if it would replace a note of the destination that has one. `check` reports `VALIDITY_INVALID`.
- **The database number is 12**: an earlier Cortex would give a note as usable anywhere.

## What is lost, and limits

- Without a use, a note of a project is not usable from another, and a note of no project only where no project is given.
- A memory with any scope or use cannot be copied into a single file.
- Links still do not travel in that single file (annex A7).
- A correction of a dated note has no date until one is said (`review list` asks for it): meanwhile the question does not refuse it for its date.
- Reading such a note, and the notes that rest on it, is unchanged: only the question speaks of the dates of what a note rests on.
- A word saved before that same text was withdrawn stays in the database file where it is, although nothing gives it: withdrawing does not rewrite it. Correct the note with another scope, or none, to take it out of force.
- A rule whose word is hidden can no longer be used until it is corrected. Without the key of withdrawals every word is hidden while there are marks, and `export-set` stops.
- The queue of proposals keeps what a program proposed until it is decided, as it does with a text: nothing of the database takes it.
- A word is compared as a whole text is: a value that only contains a withdrawn text is not one.
- A yes of `true` says that the conditions Cortex knows are met, not that the rule is right.

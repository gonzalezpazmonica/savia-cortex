# When what Cortex knows disagrees

If a note that `search` or `find` returns contradicts another one, and you have not said yet what to do about it, the hit says so. The context of a task and the start of a session say it the same way, on the note.

```json
"conflict": {"code": "PENDING_CONTRADICTION",
  "message": "Hay otra nota que dice otra cosa; está en la bandeja.",
  "proposal_ids": ["ca54415c-024a-4fee-ade9-3fea5b1f4558"]}
```

The message is always the same: "There is another note that says something else; it is in the tray." Say you ask when the workshop opens and get "it opens at 8", while another note says 9. The answer is still the first note, now marked. If the other note also matches your question, it comes too, with the same identifier.

It only reports contradictions already found, by the rules of the tray or by a model you asked. No mark does not mean that all your notes agree.

## Turn it on

- **Claude Code:** start the server with `--proposals <store>`, the store where the tray is.
- **Command line:** set `CORTEX_PROPOSALS_DB` to that store.

## Settle it

In the terminal, `cortex ordenar ver <scope.json> <database> <store> contradiction` shows both notes whole, and `cortex ordenar aplicar` takes your answer ([how](../contracts/tidy-v0.md)). Keeping one, setting one or both aside, or correcting a note ends the mark. So does answering that both hold, or saying no: Cortex remembers it until one of the two notes changes. Those two answers cannot be undone: `cortex ordenar deshacer` finds nothing to give back. To ask about the two notes again, correct one of them.

An answer that changed your notes (keeping one, setting aside) can be undone: the card waits again and the mark comes back. A mark also returns when a note comes back another way, such as `cortex recover` or undoing a union, since its card is kept while the note is away. Withdrawing a note ends it for good.

## Why there is no percentage

Cortex does not know which of the two is right, and a number would look as if it did. It tells you that there is a disagreement and where to read it; you decide.

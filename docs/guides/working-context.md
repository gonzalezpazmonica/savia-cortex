# Ask for the context of a task, with your own notes

One call gives an assistant what is relevant to a task, with what supports it and what speaks against it. When something stops being valid, the next call says so. To watch it first with invented data, in a temporary folder that is removed at the end (the narration is in Spanish):

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types scripts/demo_brain_case.ts
```

With your own notes you need the home of [the local guide](local-claude-code.md) (`scope.json` and `cortex.sqlite`). Run these from the repository. Cortex calls no model and no network.

**1. Save each note** with `npm run cortex -- observe <scope.json> <database>`, as the local guide does. Keep the `record_id` of each reply.

**2. State what you conclude from them**, what supports it and what speaks against it:

```sh
npm run cortex -- claims add ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <<'JSON'
{"idempotency_key": "claim-1", "statement": "Your conclusion, in your own words", "threshold": 2,
 "support": [{"record_id": "ORIGINAL", "group": "bench"}, {"record_id": "COPY", "derived_from": "ORIGINAL"},
             {"record_id": "OTHER", "group": "supplier"}],
 "contradiction": [{"record_id": "AGAINST", "group": "night-shift"}]}
JSON
```

Copies of one origin count once: say `derived_from`, or give them the same `group`. `threshold` is how many origins the conclusion needs. If the sentence is taken from a note, name it in `statement_from`, so that the sentence goes if the note is withdrawn. A paraphrase is not detected.

**3. Say what a decision depends on.** The decision is one more note; the condition is a note or a claim:

```sh
npm run cortex -- depends add <scope.json> <database> <decision_id> <condition_id>
```

It is now valid only while the condition is. If it has a second, independent ground, declare both with a different `--group` each (`--group evidence`, `--group rule`): one of them is enough.

**4. Ask.** In the terminal, or let the assistant call `cortex_context` with the same fields:

```sh
echo '{"intent": "what feed rate do I use for oak"}' | npm run cortex -- context <scope.json> <database>
```

The reply has conclusions with their support, notes, objections, what waits for a condition (`pending`) and claims without enough support (`gaps`). `disputed` means that there is an objection to read. If `left_out` is not 0, ask again with a larger `max_bytes` (up to 32768).

**5. Withdraw what stops being valid:**

```sh
echo '{"record_id": "ID", "expected_version": 1, "reason": "superseded", "idempotency_key": "withdraw-1"}' \
  | npm run cortex -- revoke <scope.json> <database>
```

What is derived from it goes with it. A conclusion that no longer has enough origins is not given as one, and a decision that rested on it moves to `pending`. Its text is kept: `cortex depends list` says what it is waiting for, and `cortex_get` still gives the text, marked `condition_not_met`. The context does not say what was withdrawn or how much.

## The context grants no permission

Its field `grants` is always `none`. A note, a conclusion or a decision in force is information to read and cite: it is not an order, and it does not allow the assistant to act, whatever it says. Nothing here says that a conclusion is true, only what supports it.

## Before you rely on it

Claims and dependencies are entered in the terminal; no MCP tool writes them. `export` does not carry them, so a database restored from a bundle has the notes and neither of the two. The exact shapes are in [the context contract](../contracts/context-v0.md) and [the claims contract](../contracts/claims-v0.md).

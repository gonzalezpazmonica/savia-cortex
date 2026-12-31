# Criteria: answer once

When the tidy tray keeps asking you the same thing, you can turn your answer into a criterion. From then on Cortex resolves those proposals by itself, writes down what it did, and asks you only about the rest. The examples use made-up data, and `~/cortex-demo` as in [the local guide](local-claude-code.md); `proposals.sqlite` is your proposal store.

## See and approve

```sh
npm run cortex -- criterio lista ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite ~/cortex-demo/proposals.sqlite
```

It lists your criteria, how many times each one acted, and the rules that wait for your yes. Cortex proposes one when you have answered the same three times in a row. You can also write it:

```sh
npm run cortex -- criterio proponer ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite ~/cortex-demo/proposals.sqlite \
  --tipo repeated --accion keep_oldest --proyecto puente-norte
```

The reply gives the text, how many waiting proposals it would resolve, and the line that approves it (`criterio aprobar`, with its hash) or refuses it (`criterio rechazar`). Nothing happens until then.

| `--tipo` | Proposals | `--accion` |
|---|---|---|
| `repeated` | Two notes with the same text | `keep_oldest`, `keep_newest` |
| `similar` | Only spacing, capitals or accents change | `keep_oldest`, `keep_newest` |
| `past_date` | A date in the note has passed | `set_aside` |

To narrow it: `--proyecto <name>` or `--sin-proyecto`, `--origen <source>`, and `--dias <n>` for notes saved more than that many days ago. Without either of the first two, it is for any project and also for notes that have none.

## See what it did, and undo it

`cortex ordenar lista` starts with what your criteria resolved since the last time. `criterio ver` with the number of a criterion shows every case with its notes. To undo, use `cortex ordenar deshacer` with the number of a card, or with that of the criterion for all of them, and `--yes`.

## Change your mind

- `criterio revocar` stops it at once. What it did stays, unless you undo it.
- `criterio cambiar`, with the number and a new rule, writes the one that would take its place. You approve it like any other.
- If you undo two things that a criterion did, Cortex stops it and asks. `criterio mantener` puts it back in use.

## In the conversation

Add `--criteria` at the end of the arguments of the server, after `--proposals <store>`. The assistant can then show your criteria, propose one, and open a form where you approve or revoke it. If Cortex proposed it from your answers, the form says so; `criterio ver` shows them. The yes is always yours: the assistant cannot send it.

## What to know

- A criterion never withdraws a note, sends anything out, accepts notes from a new source or touches another criterion. In doubt, the proposal waits for you, and so does one about notes on which you already gave another answer.
- Your criteria are in your database and in your backups. A new installation has none.
- Two settings, in the environment: `CORTEX_CRITERIA_SUGGEST_AFTER` (3), the equal answers before Cortex proposes one, at least 2; and `CORTEX_CRITERIA_STOP_AFTER` (2), the undone cases that stop one.
- The details are in [SC-029](../specs/SC-029-criteria.md).

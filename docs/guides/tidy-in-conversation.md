# Tidy the memory in the conversation

Cortex can find notes that repeat, contradict each other or speak of a date that has passed. It proposes what to do, and you answer here, in a form. Until you do, nothing changes and nothing of the tray is used to answer you. The rules are in [SC-021](../specs/SC-021-tidy-in-conversation.md), still a proposal.

## Turn it on

Add `--form --tidy` at the end of the server arguments, after `--proposals <store>`. It needs a client that can show MCP forms, as in [the form guide](form-approval.md).

## Look at a batch

When a conversation starts, the assistant can tell you how many proposals wait: "12 propuestas de limpieza esperan". Only the number. When you want to see them, ask: "enséñame la limpieza pendiente".

The assistant shows you the notes and Cortex opens the form. **What counts is what the form says**: Cortex writes it from your notes. If the assistant told you something else, believe the form.

## Answer

Each number is a card, usually with two notes, `1ª` and `2ª`. Nothing is marked for you.

| Option | What it does |
|---|---|
| `quedarme con la 1ª` / `la 2ª` | That one stays as it is; the other goes to its history |
| `apartar la 1ª` / `la 2ª` | It stops being used and [can be recovered](set-aside.md) |
| `valen las dos` | Nothing changes, and it is not proposed again while neither changes |
| `ninguna vale: apartar las dos` | Sets both aside. Only when they contradict each other |
| `no cambiar nada ni volver a proponerlo` | As it says |
| `dejar para luego` | It goes on waiting, as a card you leave blank does |

`Accept` applies at once everything you answered. `Esc` or `Decline` change nothing, also on a page, and what you had answered is lost.

**Exact repeats** take one yes for all: `sí, dejar una de cada`. You can also choose `contestar una por una`.

## Read what does not fit

If a card says `Faltan 5 líneas`, choose `leer enteras las dos notas` and then `Accept`. Cortex shows you each note by pages: `Accept` goes on to the next one. On the last page you can answer; if not, you go back to the batch, with what you had already answered still marked.

A card with missing lines that you did not read to the end is not applied, whatever you answered. It goes on waiting, and the assistant tells you.

## Undo

Say "deshaz la última limpieza", or name one card. Cortex asks you in a form what comes back. There is no time limit, but a note that was withdrawn does not come back, and if the note that stayed changed since, the terminal shows you both things and you decide.

## If there is no form

The assistant gives you the terminal command that shows the same notes whole. Nothing has changed. The same happens if you leave the form unanswered for five minutes.

If your terminal has fewer than 80 columns and you see a line cut with `…` that does not say how much is missing, press `Esc` and widen it.

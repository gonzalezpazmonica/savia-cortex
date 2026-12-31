# Tidy the memory in the conversation

Cortex can find notes that repeat, contradict each other, can be joined or speak of a date that has passed, and lessons that come from what happened. It proposes what to do, and you answer here, in a form. Until you do, nothing changes and nothing of the tray is used to answer you. The rules are in [SC-021](../specs/SC-021-tidy-in-conversation.md), still a proposal.

## Turn it on

Add `--form --tidy` at the end of the server arguments, after `--proposals <store>`. It needs a client that can show MCP forms, as in [the form guide](form-approval.md).

## Look for what to tidy

Say "busca qué se puede ordenar en la memoria". Cortex compares your notes on this machine and sends nothing.

If you have [set up a model](language-model.md), you can also say "busca también con el modelo". It finds contradictions and the same idea in other words. **Before anything leaves, a form says how many notes would, to where and to which model.** Choose `leer el aviso entero y las notas` to read each one, `enviar esas notas y buscar` to say yes, or `no enviar nada`. `Esc` sends nothing. To take a note out, use the terminal. The search can take minutes; if you cancel it, what it found stays.

The model asks about pairs. To know with which sentences two notes with the same idea can be joined, say "busca cómo unir las que dicen lo mismo". It shows you its own notice.

The server needs `CORTEX_MODEL_CONFIG` in its environment, with the path of your model configuration.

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
| `unirlas en la nota que se enseña` | The note under `Queda` takes the place of both, which go to their history. `Fuera` is what it does not say |
| `guardarla y usarla` | Saves the lesson as one more note |
| `no guardarla ni volver a proponerla` | The lesson is not saved |
| `dejar para luego` | It goes on waiting, as a card you leave blank does |

`Accept` applies at once everything you answered. `Esc` or `Decline` change nothing, also on a page, and what you had answered is lost.

**Exact repeats** take one yes for all: `sí, dejar una de cada`. You can also choose `contestar una por una`.

## Read what does not fit

If a card says `Faltan 5 líneas`, choose `leer enteras las dos notas` and then `Accept`. Cortex shows you each note by pages: `Accept` goes on to the next one. On the last page you can answer; if not, you go back to the batch, with what you had already answered still marked.

A lesson always has missing lines: they are the cases it comes from, with those that ended in another way. Of a union you can also open its two notes.

A card with missing lines that you did not read to the end is not applied, whatever you answered. It goes on waiting, and the assistant tells you.

## Undo

Say "deshaz la última limpieza", or name one card. Cortex asks you in a form what comes back. For what one of [your criteria](criteria.md) did, say "deshaz lo que hizo ese criterio". A lesson that you undo stops being used and [can be recovered](set-aside.md). There is no time limit, but a note that was withdrawn does not come back, and if the note that stayed changed since, the terminal shows you both things and you decide.

## If there is no form

The assistant gives you the terminal command that shows the same notes whole. Nothing has changed. The same happens if you leave the form unanswered for five minutes.

If your terminal has fewer than 80 columns and you see a line cut with `…` that does not say how much is missing, press `Esc` and widen it.

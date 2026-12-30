# Control questions

Ten or twenty questions of yours, each with the notes you expect. Cortex asks them when you say, and around a restore, a join or a schema migration, and says which ones no longer answer the same. It is a way to see that nothing was lost. Proposed in [SC-035](../specs/SC-035-control-questions.md).

## Keep a question

A question is made from a real search: what comes out now is what is expected. Nothing counts until you say yes.

```bash
npm run --silent cortex -- controles guardar scope.json cortex.sqlite proposals.sqlite --encontrar "horario del taller"
npm run --silent cortex -- controles aceptar scope.json cortex.sqlite proposals.sqlite <draft_id>
```

- `--buscar` asks with `search`, `--encontrar` with `find`. The first 10 notes are looked at.
- `--espera <id>` (repeatable) keeps only these as expected; `--sin <id>` names a note that must not come out.
- `pendientes`, `rechazar <draft_id>`, `borrar <id>` and `actualizar <id>` do what they say. All changes wait for a yes, given in the terminal. A pending draft lasts 7 days.
- There can be 50 questions.

## Ask them

```bash
npm run --silent cortex -- controles pasar scope.json cortex.sqlite
```

Each question is `igual` or `DISTINTA`, with the reference that is missing (`falta`) or too many (`sobra`). No text of a note is shown. The command exits with 1 if any changed or could not be asked. `--json` gives the same as data, and `controles lista` the questions.

An expected note that you withdrew, set aside or corrected is not a loss: the question says so and offers `controles actualizar`. A question whose own text says something withdrawn is shown without its text, and does not travel.

## Around a restore, a join or a migration

At the end, one line on standard error, `{"warning":"CONTROL_QUESTIONS",...}`, says how they answer, or `"compared":false` if they could not be compared. It informs: nothing is blocked or undone.

A restore goes into an empty database, so to compare with what you had, name it:

```bash
npm run --silent cortex -- restore-set scope.json new.sqlite --compare-with old.sqlite
```

`restore` and `scripts/copia_diaria.ts recuperar` take the same option. Without it, the questions of the copy are asked of what came back.

## Copies

- `export-set` carries them and its answer says how many (`control_questions`); `"control_questions": false` in its request leaves them out. They are your own words: leave them out of a copy meant for somebody else.
- The single file of `export` does not carry them.
- `scripts/join_stores.ts` brings those of the source. Its summary and its report name the ones that do not enter: those that ask what the destination already asks while expecting other notes (the destination's stays), and those whose text says something withdrawn.

## By MCP

With `--controls`, the server publishes `cortex_control_check` and, with `--proposals`, `cortex_control_propose`, which only leaves a draft for you to accept in the terminal. Each call leaves its own draft, also when it repeats an earlier one, so that nothing it answers says whether a text was withdrawn. A change that gives the question again expects what comes out now, unless it names what to expect.

# Things with a name

Your notes may call one place «el taller», «Talleres Ruiz» and «Ruiz». Tell Cortex once that they are the same, and ask for all of it together. The examples use made-up data, and `~/cortex-demo` as in [the local guide](local-claude-code.md); `proposals.sqlite` is your proposal store.

## Create a thing and give it other names

```sh
npm run cortex -- nombres crear ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite ~/cortex-demo/proposals.sqlite --nombre "el taller" --clase sitio
```

It is a proposal: accept it with `cortex proposals`, as any other ([guide](local-claude-code.md)). Its identifier (`e-…`) is in the reply of the yes. Then:

```sh
npm run cortex -- nombres otro ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite ~/cortex-demo/proposals.sqlite <id> --nombre Ruiz
```

`nombres unir … <id> <id to retire>` says that two things are one; it is a proposal too. The retired identifier stays as history.

`nombres sugerir …` looks, only when you ask, for names in capitals that are in several notes, and leaves them in the tray with the number of notes. Refuse the ones you do not want; they are not proposed again. A name longer than 128 bytes is not proposed.

## Ask

```sh
npm run cortex -- nombres que ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite Ruiz
```

The reply has `outcome`:

- `thing`: the thing, its names and `notes`, the notes in use that name it, the newest first. Whole words, without capitals or accents. `shared_name_notes` name it only by a name that another thing also has. `truncated` says that there are more.
- `several`: two things have that name. `candidates` says which; ask again with one `id`.
- `unknown`: nothing has that name. Use `find`.

A note that was withdrawn, corrected or set aside does not come out.

## Correct it

These act at once:

```sh
npm run cortex -- nombres no-es  ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <id> <record_id>   # that note is not about it
npm run cortex -- nombres si-es  ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <id> <record_id>   # it is, after all
npm run cortex -- nombres olvidar ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <id> --nombre Ruiz  # not one of its names
```

`si-es` also undoes a `no-es` said of an earlier version of the note, and answers `NOT_FOUND` when there is nothing to undo.

`--default` stands for the paths of your default memory.

## With Claude Code

Add `--names` at the very end of the arguments of the server, after `--proposals <store>` and any other flag. The assistant gets `cortex_about` and `cortex_propose_name`. The yes stays yours, in your terminal.

## Copies

`export-set` and `restore-set` carry the things. `export` does not. A proposal whose name or class says something withdrawn is shown in `proposals` without it: refuse it. Joining two databases stops if the one that comes in has things.

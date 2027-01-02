# Keep what happened: outcome episodes

An episode is a short note to yourself about one attempt: what you wanted, what was seen, how it ended and what is still unknown. Cortex does **not** answer with episodes. They are raw material from which lessons can be proposed, and a lesson only enters the memory when a person approves it.

## Record one

You name the file. It is not the database and not the proposal store.

```sh
node --disable-warning=ExperimentalWarning --experimental-strip-types src/cli.ts \
  episodes record scope.json cortex.db episodes.db <<'JSON'
{
  "idempotency_key": "demo-build-1",
  "intent": "publish the demo site",
  "reporter": "assistant",
  "observed": "the build stopped at the image step",
  "evidence": [{"kind": "exit_code", "code": 1}],
  "verdict": "bad",
  "uncertainty": "not tried with an empty cache",
  "date": "2026-01-15T10:00:00Z",
  "project": "demo"
}
JSON
```

Without `evidence` the episode is kept as `told`: the account of who reports it. With an exit code, a file and its SHA-256, or the id of a run, it is kept as `observed`. Cortex does not open any of them.

`list`, `show <episode_id>` and `forget <episode_id>` take the same three files. All fields, ceilings and errors are in the [contract](../contracts/episodes-v0.md).

## When you follow a method

If you ran an operation by a written method, say which, and why it did not end well:

```json
{"operation_id": "publish-site", "step_id": "build-images", "method_id": "static-deploy", "method_edition": "2", "result_class": "environment_block"}
```

Add them to the fields above. They are identifiers without spaces, not sentences. `environment_block` means that it could not be run, so it does not count against the method; `method_failure`, that the method was wrong; `execution_failure`, that it was run badly. Three bad results of the same class in one operation are reported by `cortex lessons look` even if you described each attempt in other words.

## What not to put in

- **Whole conversations or logs.** Write the one thing that happened; each field is small on purpose.
- **Keys, passwords, tokens.** Nothing here recognises a secret.
- **Data about people.** No names, addresses or anything about someone's health or private life. `reporter` can be a role, such as `assistant` or `operator`.

If you withdraw a note, name it in `notes` when you record: then the episode goes with it for certain. Also a short withdrawn note is found glued by punctuation inside a file name or a run id, and that episode is refused or hidden. Recognising its text alone [has limits](../contracts/episodes-v0.md#what-is-not-recognised).

## Forgetting, copies and deleting the file

`forget` deletes an episode from the file for good. There is no undo.

The episode file is **not** part of the memory's backup: `export` does not carry it and `restore` does not bring it back. If you lose or delete it you lose the episodes, and with them what lessons could still be proposed from them. Notes already approved stay. Deleting the file changes no answer of Cortex.

A file holds 100 episodes. When it is full, `record` says so; forget the ones you no longer need or name a new file.

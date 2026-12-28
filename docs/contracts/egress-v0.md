# The way out, version 0

**Status:** PROPOSED with [SC-018](../specs/SC-018-egress-permit.md). Implementation: `src/egress_config.ts`, `src/egress.ts`, `src/egress_cli.ts`.

What decides which notes may leave this machine for a language model, what the person is shown before and what is written down after. **Nothing here opens the network**: no model is connected yet. Cortex opens, searches, saves and withdraws the same without a model and without a network.

## What this does not cover

- **What an assistant reads through MCP already goes to the provider of that assistant. This permit does not act there.** Nor on `cortex read`, `search`, `find` or `export`, nor on a program that reads the database file.
- The text of a note is sent as it is. A name, a date or a path written inside it leaves with it. Nothing recognises sensitive content: what keeps a note in is that its project is not allowed.
- A withdrawn text is recognised as [SC-014](../specs/SC-014-withdrawn-content-seen-again.md) recognises it: the same text but for spaces and capitals. A reworded one is not, and a withdrawal that left no mark cannot be compared.
- `local` means an address of this machine. What the program listening there does with the text cannot be seen.
- A note withdrawn once its delivery has been handed to the sender has left.
- **One yes is good for more than one delivery**: while nothing of the notice changes, `deliver` sends it again each time it is asked with that fingerprint. Only the caps limit it. The piece that asks for the yes has to call it once per yes.
- The receipts are a file of their owner. Whoever can write or delete it changes what the month adds up to.

## Configuration

One JSON file per person, apart from the identity, named by `CORTEX_MODEL_CONFIG`. **Without it the provider is `none` and no project is allowed.** A file that others can read or write is refused (`EGRESS_CONFIG_OPEN_TO_OTHERS`; `chmod 600`). An error of this file never repeats what it holds.

```json
{
  "provider": "anthropic",
  "model": "the-model-you-chose",
  "endpoint": "https://api.example.invalid/v1",
  "allowed_projects": ["Workshop"],
  "max_tokens_per_pass": 50000,
  "max_tokens_per_month": 500000,
  "key_env": "MY_MODEL_KEY"
}
```

The keys are closed: an unknown one is `EGRESS_CONFIG_INVALID`.

| Key | Value |
|---|---|
| `provider` | `none` (default), `anthropic` or `local` |
| `model` | Name of the model. Cortex has none of its own |
| `endpoint` | Destination, without user, password, query or fragment. `anthropic`: `https`. `local`: `127.0.0.1`, `[::1]` or `localhost` |
| `allowed_projects` | Project names, matched exactly. Empty by default |
| `max_tokens_per_pass`, `max_tokens_per_month` | Whole numbers. One delivery is one pass |
| `key_env` or `key_file` | Where the access key is: the name of a variable, or an absolute path. Never the key. Cortex does not read it |

With a provider other than `none`, `model`, `endpoint` and both caps are required. `key_env` and `key_file` are optional: Cortex asks no one for a key. A configuration file with another hard link is refused, and a symbolic link is followed to the file, whose receipts are the ones that count.

## Which notes

A current note whose `project` is exactly one of `allowed_projects`. Never: a note without a project or of another one; a withdrawn or replaced note; one derived from a withdrawn one; one the withdrawal ledger names, also in an older database; one whose text was withdrawn under another identifier; the history of a note. When what was withdrawn cannot be told (the key is missing, a ledger line cannot be read), nothing leaves.

## Notice and yes

```
cortex salida aviso <scope.json> <database> [--without <record_id>]... [--json]
cortex salida recibos [--json]
```

The notice says the destination, the provider, the model, the projects, how many notes, an estimate of tokens (bytes of the package divided by three; not a count) and gives every note whole, with its identifier and project for the person. `--without` takes a note out; a name that is not in the list is `EGRESS_UNKNOWN_NOTE`.

A yes is the `fingerprint` of one notice: a hash of the configuration, the identity and the notes listed. `deliver` makes the notice again just before the handover, in one reading of the database that lasts until the sender has been called: a withdrawal or any other write waits for it (and fails as `DATABASE_BUSY` if it takes more than 10 s), so none can be committed between the look and the handover. The configuration and the identity are read again after the notes. If, if a note, the destination, the model, a cap or anything else of it changed, it fails with `EGRESS_NOTICE_CHANGED`: nothing leaves and a new notice is needed. Without a yes there is no package. `cortex salida` asks for none and sends nothing.

## Package

```json
{"schema_version": 1, "notes": [{"n": 1, "text": "…"}]}
```

`n` means something only inside this package. No source, author, identifier, date, kind, project or namespace. The sender also gets the route (`provider`, `endpoint`, `model`, `key_env` or `key_file`), which is not part of what is sent.

## Sender

`deliver({configPath, scopePath, database, without, yes}, send)` calls `send(package, route)` once. It answers `{outcome: 'sent' | 'failed' | 'unknown', usage?: {input_tokens, output_tokens}, reply?}`. `reply` goes back to the caller and is kept nowhere. The sender is called while the database is being read: what it does before its first `await` cannot write there, and it should do no more than start. If the second line of the receipt cannot be written, `deliver` still answers, with `receipt_incomplete: true`. A sender that throws is `unknown` (`EGRESS_OUTCOME_UNKNOWN`). Only the sender opens the network; it must not follow a redirection to another destination.

## Receipts

`<configuration>.receipts.jsonl`, mode `0600`. Two lines per delivery:

| Line | Fields |
|---|---|
| `going`, on disk before the handover | `id`, `at`, `provider`, `destination`, `model`, `record_ids`, `estimated_tokens` |
| `ended` | `id`, `at`, `outcome`, `usage` (declared, or `UNKNOWN`) |

A cut in between leaves the first, read as outcome `unknown`. No line holds a text, a hash of one, the fingerprint or a key.

## Caps

Both are checked before the handover. A pass compares the estimate. A month (UTC) adds, over the receipts of this file, the declared use of each delivery, or its estimate when the use is `UNKNOWN` (also a failed one), plus the estimate of this one. The reply of the model is counted only once declared, so one delivery can end over the cap; the next one is refused. Receipts that cannot be read whole: `EGRESS_RECEIPTS_UNREADABLE`, nothing leaves. A `.lock` file beside them keeps two deliveries from fitting under the same cap; one left by a cut gives `EGRESS_BUSY` until it is deleted.

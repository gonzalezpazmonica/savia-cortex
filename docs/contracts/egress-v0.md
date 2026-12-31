# The way out, version 0

**Status:** PROPOSED with [SC-018](../specs/SC-018-egress-permit.md); providers, calls and the exam with [SC-022](../specs/SC-022-model-inside.md). Implementation: `src/egress_config.ts`, `src/egress.ts`, `src/egress_cli.ts`.

What decides which notes may leave this machine for a language model, what the person is shown before and what is written down after. **Nothing here opens the network or starts a program**: what reaches the model is `src/model_client.ts` ([cir-v0](cir-v0.md#reaching-a-model)), and it needs the permit that this part gives. Cortex opens, searches, saves and withdraws the same without a model and without a network.

## What this does not cover

- **What an assistant reads through MCP already goes to the provider of that assistant. This permit does not act there.** Nor on `cortex read`, `search`, `find` or `export`, nor on a program that reads the database file.
- The text of a note is sent as it is. A name, a date or a path written inside it leaves with it. Nothing recognises sensitive content: what keeps a note in is that its project is not allowed.
- A withdrawn text is recognised as [SC-014](../specs/SC-014-withdrawn-content-seen-again.md) recognises it: the same text but for spaces and capitals. A reworded one is not, and a withdrawal that left no mark cannot be compared.
- **`orden` counts as leaving the machine.** Cortex cannot know where the program sends what it is given.
- `local` means an address of this machine. What the program listening there does with the text cannot be seen.
- A note withdrawn once its delivery has been handed to the sender has left.
- A yes is used up by the receipts. Whoever deletes or cuts that file can bring an old one back to life.
- The receipts are a file of their owner. Whoever can write or delete it changes what the month adds up to.

## Configuration

One JSON file per person, apart from the identity, named by `CORTEX_MODEL_CONFIG`. **Without it the provider is `none` and no project is allowed.** A file that others can read or write is refused (`EGRESS_CONFIG_OPEN_TO_OTHERS`; `chmod 600`). An error of this file never repeats what it holds.

```json
{
  "provider": "orden",
  "model": "the-model-you-chose",
  "command": "/absolute/path/of/the/program",
  "args": ["--one-answer", "--model", "{model}"],
  "allowed_projects": ["Workshop"],
  "max_calls_per_pass": 360,
  "max_calls_per_month": 1000,
  "max_tokens_per_pass": 100000,
  "max_tokens_per_month": 500000
}
```

The keys are closed: an unknown one is `EGRESS_CONFIG_INVALID`. **There is no key for an access key**: Cortex keeps, reads and asks for none. The program uses the session it already has.

| Key | Value |
|---|---|
| `provider` | `none` (default), `orden` (a program of the person) or `local` (a server of this machine) |
| `model` | Name of the model. Cortex has none of its own |
| `command` | `orden` only. Absolute path of the program |
| `args` | `orden` only. List of arguments, 64 at most. `{model}` in one stands for `model`. No shell reads them and no text of a note is put in them. They are shown in the notice: do not write a secret there |
| `endpoint` | `local` only. Full address of the chat service, without user, password, query or fragment, on `127.0.0.1`, `[::1]` or `localhost` |
| `context_tokens` | `local` only. How many tokens the server was started to hold |
| `deadline_seconds` | Longest wait for one reply, 1–3600. 120 by default |
| `allowed_projects` | Project names, matched exactly. Empty by default |
| `max_calls_per_pass`, `max_calls_per_month` | Whole numbers. A pass is what one yes is given to |
| `max_tokens_per_pass`, `max_tokens_per_month` | Whole numbers: the size, in tokens. There is no cap in money: with a subscription the cost is quota |

With a provider other than `none`, `model`, the four caps and the keys of that provider are required, and those of the other one are refused. A configuration file with another hard link is refused, and a symbolic link is followed to the file, whose receipts are the ones that count.

## Which notes

A current note whose `project` is exactly one of `allowed_projects`. Never: a note without a project or of another one; a withdrawn or replaced note; one derived from a withdrawn one; one the withdrawal ledger names, also in an older database; one whose text was withdrawn under another identifier; the history of a note. When what was withdrawn cannot be told (the key is missing, a ledger line cannot be read), nothing leaves.

## Notice and yes

```
cortex salida aviso <scope.json> <database> [--without <record_id>]... [--json]
cortex salida recibos [--json]
```

The notice says the destination (the program with its arguments, or the address), the provider, the model, the projects, how many notes, how many calls, an estimate of tokens for all of them (bytes divided by three; not a count) and gives every note whole, with its identifier and project for the person. `--without` takes a note out; a name that is not in the list is `EGRESS_UNKNOWN_NOTE`.

A yes is the `fingerprint` of one notice: a hash of the configuration, the identity, the notes listed, the number of calls and how many deliveries the receipts already hold. **It is good once**: a delivery writes its line, and from then on the same yes is `EGRESS_NOTICE_CHANGED`. With a plan of several calls it is good for each of them once and in order (`done`), with no other delivery in between. Receipts that cannot be read give no notice (`EGRESS_RECEIPTS_UNREADABLE`). `deliver` makes the notice again just before the handover, in one reading of the database that lasts until the sender has been called: a withdrawal or any other write waits for it (and fails as `DATABASE_BUSY` if it takes more than 10 s), so none can be committed between the look and the handover. That holds because of how Cortex keeps its database; one that was put in WAL mode, where a reader holds back no writer, gives no notice and lets nothing leave (`UNAVAILABLE`, `DATABASE_IN_WAL`). The configuration and the identity are read again after the notes. If a note, the destination, the model, a cap or anything else of it changed, it fails with `EGRESS_NOTICE_CHANGED`: nothing leaves and a new notice is needed. Without a yes there is no package. `cortex salida` asks for none and sends nothing.

## Package

```json
{"schema_version": 1, "notes": [{"n": 1, "text": "…"}]}
```

`n` means something only inside this package. No source, author, identifier, date, kind, project or namespace. The sender also gets the route (`provider`, `model`, `deadline_ms` and `command` with `args`, or `endpoint` with `context_tokens`), which is not part of what is sent. A route is also a permit for the calls that were counted: `src/model_client.ts` refuses one that this part did not give, or that is spent.

## Sender

`deliver({configPath, scopePath, database, without, yes}, send)` calls `send(package, route)` once. It answers `{outcome: 'sent' | 'failed' | 'unknown', usage?: {input_tokens, output_tokens}, reply?}`. `reply` goes back to the caller and is kept nowhere. The sender is called while the database is being read: what it does before its first `await` cannot write there, and it should do no more than start. If the second line of the receipt cannot be written, `deliver` still answers, with `receipt_incomplete: true`. A sender that throws is `unknown` (`EGRESS_OUTCOME_UNKNOWN`). Only the sender reaches the model; it must not follow a redirection to another destination.

A pass of several calls gives `plan: {calls, overhead_bytes}` to the notice and to each delivery, and `done`, the calls already made. **Each call is a delivery of its own**, with its last look and its receipt, so a note withdrawn between two of them is not sent again. The first call is refused when all of them do not fit under the caps.

`holds`, if given, is asked with the database in every look, also the last one: with a no there is no notice and nothing leaves (`EGRESS_NOTICE_CHANGED`). It can only keep notes in. The tidy uses it for a note that holds a withdrawn text inside ([tidy-v0](tidy-v0.md#asking-a-model-srctidy_modelts)).

`deliverExam` is the same handover for the exam of a model. It names no database, so no note can leave by it.

`deliverFile` is the same handover for the sentences of a file that the person names ([SC-030](../specs/SC-030-perceive.md)). No note goes. It needs the project among `allowed_projects`, the yes to a notice of exactly those sentences, the caps and a receipt per call; the database is only read, to know that nothing was withdrawn since the sentences were looked at.

## Receipts

`<configuration>.receipts.jsonl`, mode `0600`. Two lines per delivery:

| Line | Fields |
|---|---|
| `going`, on disk before the handover | `id`, `at`, `purpose` (`notes`, `exam` or `file`), `provider`, `destination` (the program without its arguments, or the address), `model`, `record_ids`, `calls`, `estimated_tokens`, `call` (which one of its plan, from 0; only of notes and of a file) |
| `ended` | `id`, `at`, `outcome`, `usage` (declared, or `UNKNOWN`), `calls` if fewer were made |

A cut in between leaves the first, read as outcome `unknown`. No line holds a text, a hash of one, the fingerprint or an argument.

## Caps

All four are checked before the handover. A pass compares its calls and the estimate. A month (UTC) adds, over the receipts of this file, the calls and the declared use of each delivery, or its estimate when the use is `UNKNOWN` (also a failed one), plus the estimate of this one. The reply of the model is counted only once declared, so one delivery can end over the cap; the next one is refused. Receipts that cannot be read whole: `EGRESS_RECEIPTS_UNREADABLE`, nothing leaves. A `.lock` file beside them keeps two deliveries from fitting under the same cap; one left by a cut gives `EGRESS_BUSY` until it is deleted.

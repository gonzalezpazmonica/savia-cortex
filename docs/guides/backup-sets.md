# Copy, check and bring back a memory of any size

`export` writes one file of at most 4,096 notes and 8 MiB. Past that, `export-set` copies a namespace as a folder of numbered parts, without that limit, `check-set` says whether a copy is whole, and `restore-set` puts it back, all of it or nothing.

> **Status: PROPOSED.** The format is version 5, in [its contract](../contracts/backup-set-v5.md). `export` and `restore` go on working as before, also with your older files.

Run the commands from the folder where you cloned Cortex, in one terminal. The example uses made-up data in `~/cortex-copies`. If you have no database yet, start with [the guide for Claude Code](local-claude-code.md).

## 1. An example to practise with

Two notes. The second one will be withdrawn later.

```sh
mkdir -m 700 ~/cortex-copies
printf '%s\n' '{"principal":"demo-operator","namespace":"demo"}' > ~/cortex-copies/scope.json
printf '%s\n' '{"source_ref":"fixture:lamp","observed_at":"2026-12-01T09:00:00Z","text":"The lighthouse demo lamp is changed every spring.","idempotency_key":"lamp"}' |
  npm run --silent cortex -- observe ~/cortex-copies/scope.json ~/cortex-copies/cortex.sqlite
printf '%s\n' '{"source_ref":"fixture:door","observed_at":"2026-12-01T09:00:00Z","text":"The demo door code is 0000.","idempotency_key":"door"}' |
  npm run --silent cortex -- observe ~/cortex-copies/scope.json ~/cortex-copies/cortex.sqlite > ~/cortex-copies/door.json
```

## 2. Copy

`directory` is a full path where there is nothing yet. Others can go on saving meanwhile.

```sh
printf '{"directory":"%s","history":true}\n' ~/cortex-copies/copy-1 |
  npm run --silent cortex -- export-set ~/cortex-copies/scope.json ~/cortex-copies/cortex.sqlite
```

`"history":true` also copies the old texts of corrected notes. Without it, the answer says in `history_left_out` how many stay out.

To come back you need four things, not only the folder. Keep them on another disk:

| What | Where it is | When to copy it again |
|---|---|---|
| The copy | The folder you named | When you want a newer one |
| The withdrawal ledger | `<database>.withdrawn` | After every withdrawal or correction |
| The latest watermark | The answer of `export-set`, `revoke` and `withdraw` | After every withdrawal. Keep it apart from the other three |
| The key | `withdrawal.key` in the state directory: `CORTEX_STATE_DIR`, or else `~/.local/state/savia-cortex` | Once. It appears with the first withdrawal |

## 3. Check

It opens no database and changes nothing. Run it after copying the folder to another disk, and from time to time.

```sh
printf '{"directory":"%s"}\n' ~/cortex-copies/copy-1 |
  npm run --silent cortex -- check-set ~/cortex-copies/scope.json
```

`"complete":true` means that every byte is the one that was written. Otherwise the answer names the part that is missing or damaged: use another copy.

## 4. Something is withdrawn after the copy

The copy does not know about it. The ledger and the new watermark do.

```sh
door=$(node -p 'JSON.parse(fs.readFileSync(0, "utf8")).record_id' < ~/cortex-copies/door.json)
printf '{"record_id":"%s","expected_version":1,"reason":"no longer wanted","idempotency_key":"door-out"}\n' "$door" |
  npm run --silent cortex -- revoke ~/cortex-copies/scope.json ~/cortex-copies/cortex.sqlite |
  node -p 'JSON.parse(fs.readFileSync(0, "utf8")).watermark' > ~/cortex-copies/watermark
```

## 5. Bring it back

Always into a new path, never over the database you have. Put the **current** ledger beside it, with its name, and give the **latest** watermark:

```sh
cp ~/cortex-copies/cortex.sqlite.withdrawn ~/cortex-copies/back.sqlite.withdrawn
printf '{"directory":"%s"}\n' ~/cortex-copies/copy-1 |
  CORTEX_WITHDRAWAL_WATERMARK=$(cat ~/cortex-copies/watermark) \
  npm run --silent cortex -- restore-set ~/cortex-copies/scope.json ~/cortex-copies/back.sqlite
```

On another computer, put `withdrawal.key` in its state directory first, readable only by you (`chmod 600`).

Look at what came back. The first note has its text. The second is there without it, although the copy still had it:

```sh
printf '{}\n' | npm run --silent cortex -- export ~/cortex-copies/scope.json ~/cortex-copies/back.sqlite
```

Then use the new path in your commands and in your assistant.

## If it stops

In every case nothing was restored, and the copy is as it was.

| Answer | What to do |
|---|---|
| `SET_...` | The copy is not whole or not valid. Use another one |
| `WITHDRAWAL_LEDGER_MISSING`, `WITHDRAWAL_LEDGER_STALE` | The ledger beside the new path is missing, or is older than the watermark. Bring the current one |
| `WITHDRAWAL_WATERMARK_MISSING` | Give the latest watermark you kept. Do not use an older one to get past this: what was withdrawn since would come back |
| `WITHDRAWAL_KEY_MISSING` | Bring `withdrawal.key` |
| `WITHDRAWN_BEFORE` | A note, an old text or a claim repeats a text that you withdrew somewhere else. `record_ids` says which. To keep it, run the command again adding `--keep <id>` for each one |
| `TARGET_NOT_EMPTY` | There is something at the new path. If an earlier `restore-set` seemed to be cut, it had finished |
| `RESTORE_IN_PROGRESS`, `DATABASE_BUSY` | Another command is using that database. Wait for it to end |

If the computer goes off half way, run the same command again. The new database is either empty or complete, never half full.

## What is not in a copy

- Other namespaces: make one copy for each.
- Your [control questions](control-questions.md), only if you ask with `"control_questions":false`: otherwise they are in it.
- What was already withdrawn: only that it was, and why.
- The old texts of corrected notes, unless you ask with `"history":true`, and the free reasons of old corrections.
- Proposals that wait for your yes. A restore ends those of the store in `CORTEX_PROPOSALS_DB`.
- The record of requests already answered: after a restore, sending an old request again saves the note again.
- The ledger, the watermark and the key. That is on purpose: a copy must not decide by itself what may come back.

Copies are not encrypted. Only the permissions of the files protect them.

## An older copy keeps what you withdrew later

Withdrawing a note takes it out of the database and of every copy you make from then on. **It does not touch the copies you already had: their files still hold the text, and anyone who can open them can read it.** `restore-set` does not bring it back, because it asks the ledger. If the text must stop existing, delete the older copies, on every disk where you put them, once `check-set` says that a newer one is whole.

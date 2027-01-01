# Join databases that already exist

`scripts/join_stores.ts` brings the notes of one Cortex database into another, so that every program uses a single one. It uses no network and never writes to the source. It is not `restore`: that one only fills an empty database. The rules are in [SC-006 annex A6](../specs/SC-006-A6-join-stores.md), which is still a proposal.

Join one source at a time. The first join decides nothing about the next one.

## Before you start

- Each database is named by three paths: its scope file, the database and its state directory (`CORTEX_STATE_DIR` of the program that uses it, else `~/.local/state/savia-cortex`). The withdrawal ledger (`<database>.withdrawn`) has to be beside the database.
- The state directory holds `withdrawal.key`. If either database has marks of withdrawn texts and its key is missing, the join stops: without it a withdrawn text cannot be recognised.
- Accept or reject what is waiting for a yes in the source. Proposals are not joined.
- The destination has to exist. To start from an empty one: `printf '{}' | npm run --silent cortex -- export <scope.json> <database> > /dev/null`.

## What stops a join

Some things cannot be joined yet. If the source has notes set aside, unions made with sentences, criteria, conditions between notes, registered sources, intentions of the agenda, research inquiries, things with a name, notes with a review date or notes that say where they hold or what they may be used for, the summary counts them under `cannot_join_yet` and gives no fingerprint; `apply` answers `JOIN_NOT_YET`. It is the same if a note of the source is already in the destination but is not in use there, because it is set aside, belongs to its agenda or has a condition that is not met, or if it would stop being in use because your answers withdraw or replace its condition. In that last case another answer may let the join go on. Nothing is copied or written: go on using the two memories apart.

## 1. Read the summary

```sh
node --experimental-strip-types scripts/join_stores.ts summary \
  --to main/scope.json main/cortex.sqlite main/state \
  --from old/scope.json old/cortex.sqlite old/state
```

It is in Spanish and writes nothing. It counts the notes that enter, those already there, and those that stay out because either database withdrew them. It says first whether there is something that stops the join. It names the notes that look alike, those that say what the destination has already replaced by something else, and the questions for you. `--with-text` adds the texts you have to compare. `--json` gives the whole lists.

## 2. Answer the questions

Each question has a name of 16 characters and two options. Write your answers in a file and pass it with `--answers`:

```json
{"0f3a5c7e9b1d2f40": "keep"}
```

| Question | Options |
|---|---|
| The same text with other fields or dates | `destination` (what happens if you say nothing), `source` |
| One identifier with two texts | `destination` leaves the note of the source out; `both` gives it a new identifier |
| A note of the destination that the source withdrew | `keep`, `withdraw` |
| A text that the source withdrew and saved again (if the destination withdrew it too, it stays out and nothing is asked) | `leave_out`, `enter` |
| Current in the destination, replaced in the source | `keep`, `replace` |

Run the summary again with the file. Leave in it an answer that another answer made unnecessary: the summary says which. When nothing is left to choose, keep the fingerprint of its last line.

## 3. Join

```sh
mkdir -m 700 copies
node --experimental-strip-types scripts/join_stores.ts apply \
  --to main/scope.json main/cortex.sqlite main/state \
  --from old/scope.json old/cortex.sqlite old/state \
  --answers answers.json --confirm <fingerprint> --backup copies
```

It first copies the destination to `copies/before-join-<date>/` and checks the copy against the database. Then it writes everything in one transaction. If either database or an answer changed since the summary, it says `JOIN_CHANGED` and joins nothing: read the summary again.

If it is cut, the destination is as before or complete, with one exception: a note that you chose to withdraw, with what goes with it, and the notes derived from one that you chose to replace, may be hidden already. Run the same command again, with the same answers: it finishes, or says that there is nothing to join. If it says `JOIN_CHANGED`, something else changed: ask for a new summary.

Run the summary once more at the end: it must say `No hay nada que juntar.` Then point each program at the joined database, with its state directory. Keep the old one, unused, until you are sure.

## Go back to the copy

The [README](../../README.md) says not to put back an older copy of the database file. This is the one exception, and only with the copy that this command made and the steps below: the ledger and the key of now stay, so what was withdrawn stays withdrawn. In any other case, follow the README: `export` and `restore`.

1. Stop every program that uses the destination.
2. Put back **only** the database file:

```sh
cp copies/before-join-<date>/cortex.sqlite main/cortex.sqlite
```

3. Leave `main/cortex.sqlite.withdrawn` and `withdrawal.key` as they are now. They know what was withdrawn after the copy; the ledger inside the copy does not, and with it those texts would come back.

Notes saved after the copy are lost, and so is the joined content until you join again. A note withdrawn since then is hidden but its text is in the file again: the commands warn `WITHDRAWN_BY_LEDGER`, and `revoke` erases it.

The copy holds the texts of that day, also those you withdraw later. Once you are sure, delete it, and the old source with it.

## Control questions

Those of the source are joined too. After joining, a line says how all of them [answer](control-questions.md) compared with before.

## What does not come

Claims, proposals, idempotency keys, use counts, notes of other namespaces of the source, and the free reasons of old corrections. A program that sends an old request again to the joined database saves the note again. If the total passes 4,096 notes, `export` no longer works; the summary warns.

The same sentence with a label inside (`[decision] …`) and without it are two notes. The summary counts them as similar and you decide later which one to correct or withdraw.

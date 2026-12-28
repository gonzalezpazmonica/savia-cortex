# Set a note aside, and recover it

A note that no longer holds, such as "until 30 June, Luis signs the orders", has two ways out:

- **Set it aside** if you might want it again, or want to keep it. It stops being used and stays stored.
- **Withdraw it** (`cortex revoke`) if it must not be kept. Its text is erased and cannot be recovered.

The examples use made-up data, and `~/cortex-demo` as in [the local guide](local-claude-code.md).

## Set aside

You need the identifier of the note and its version, which is 1 for any note in use. First look at what would happen; nothing changes:

```sh
npm run cortex -- set-aside ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite RECORD_ID --version 1
```

The reply shows the whole note, says what would happen, lists in `also_affected` the notes that derive from it and in `also_claims` the conclusions that rest on any of them. To do it, repeat the command adding `--yes`:

```sh
npm run cortex -- set-aside ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite RECORD_ID --version 1 --yes
```

From then on no search, list or read gives its text, and the assistant does not see it.

## See what is set aside

```sh
npm run cortex -- set-aside ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite --list
```

Each note comes with its text and `set_aside_at`. At most 50 come at a time; `next` is the number to give to `--skip` for the rest.

## Recover

The same two steps, with `recover`:

```sh
npm run cortex -- recover ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite RECORD_ID --version 1 --yes
```

The note is in use again as it was: same identifier, text, source, dates and history.

If the same text was withdrawn since, in another note, the reply without `--yes` names that record in `withdrawn_before`, and with `--yes` alone nothing changes: it answers `WITHDRAWN_BEFORE`. To put it back in use anyway, add `--despite-withdrawal <record_id>` for each record named. See [when a withdrawn text comes back](local-claude-code.md#when-a-withdrawn-text-comes-back).

## If you save the same text again

Cortex writes nothing and answers `SET_ASIDE` with the identifier. Recover that note, or keep both by adding `"despite_set_aside": ["RECORD_ID"]` to the input of `observe`. A text that says something new is saved as usual.

## What to know

- A note set aside is still in the database file and in your backups. To erase it, withdraw it.
- A backup made before you set a note aside has it in use.
- The details are in [SC-017](../specs/SC-017-set-aside.md).

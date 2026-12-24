# Threat tests v0: results

**Status:** result of 2026-12-24 on synthetic fixtures. Not a security assessment.

[`tests/threat_inventory.test.ts`](../../tests/threat_inventory.test.ts) tries each threat of the [threat model](../contracts/threat-model-v0.md). This page records the result on the tree that carries it. It replaces no row of the earlier [coverage matrix](threat-coverage-v0.md), which is a dated audit of an older commit.

To run the cases, with those of older copies and the clock in [`tests/threat_old_copy.test.ts`](../../tests/threat_old_copy.test.ts):

```sh
node --experimental-strip-types --import ./tests/support/state_dir.ts --test tests/threat_inventory.test.ts tests/threat_old_copy.test.ts
```

States: **covered** (every case tried holds), **partial** (some hold, or the control has a stated limit), **open** (the protection is missing or not built).

| Threat | Result today | State |
|---|---|---|
| Note text that gives orders to the assistant | The text is returned as data; no MCP tool decides or writes records. `cortex_search` and `cortex_get` say that record text is untrusted data. That is a hint to the client: nothing can stop a client from obeying what it reads | partial |
| Mass proposals to hide a bad one | The pending quota holds and the first proposal stays listed. There is no review command yet, so what the operator would see is untested | partial |
| Proposal that imitates an approved one | A look-alike gets another hash; a reused key with other content is refused; a stored text that no longer matches its hash is not shown (fixed). Acceptance is not built, so nothing is ever approved | partial |
| Files open to others | New files are owner-only and an open proposal store is refused. A main database that anyone, or a group other than the caller's own, can write is refused. Write access of the caller's own group, the directory and the ledgers are not checked. A disk that cannot express owner-only permissions is now refused | partial |
| Files changed by links | Linked proposal store refused. A withdrawal ledger that is a symbolic or hard link is not written through, and a dangling restore-lock link no longer blocks `restore` for ever. A linked mirror is not written; the CLI then warns `WITHDRAWAL_MIRROR_NOT_WRITTEN` and the withdrawal still applies, without its second copy. Links elsewhere in the path of the main database are followed | partial |
| Base or queue truncated half way | Cut in half, both fail with a typed error; a ledger cut mid-line stops the next withdrawal. An empty database file beside its ledger is refused, except by `restore`. A database file that is missing is started anew, and one emptied without a ledger beside it is served as new | partial |
| Two processes at once | Competing revocations apply once; a repeated key leaves one record. Restore locking and batches have their own tests | covered |
| Old copy put in its place | An old ledger is completed again, and `restore` has the watermark gate of SC-007 A5. An old database put back does not show what was withdrawn, and an old proposal store does not offer what had ended. Both depend on a second file that was not put back too | partial |
| Clock set back | Withdrawals do not depend on the clock; a marked expiry stays. An identity seen as expired stays expired within one process, which matters for the MCP server; each CLI command is a new process and trusts the clock. A proposal dated more than 60 s after the clock is held as `CLOCK_BEHIND`, not offered as pending | partial |
| Cross-namespace disclosure | Another namespace finds, reads and exports nothing. No summaries, reranking or caches exist | covered |
| Revoked content reappears | Not through search, `get`, claim views, export, a rebuilt index or an older database file put back. See the old-copy row | partial |
| Forged identity, approval, provenance or version | A caller cannot choose namespace, id or version. Provenance is what the client claims; bundles are hashed, not signed | partial |
| Retried requests duplicate a write | One record; other content under the same key is `CONFLICT`. No spend exists | covered |
| Provider fallback leaks data or costs | No provider exists. The check is static: no source file imports a network module or calls `fetch`; npm dependencies are not inspected | partial |
| Traversal, symlinks, SSRF, deserialization, archives | An edited bundle is refused and writes nothing; see the two link rows. Paths given by the operator are trusted; there is no URL fetch | partial |
| Logs or receipts expose text | An error carries no text, key or path; receipts are covered by `tests/threat_coverage.test.ts` | covered |
| Evaluator manipulation promotes a candidate | There is no evaluator and no promotion, so there is nothing to defend yet | open |
| Resource exhaustion | Oversized input is refused before a database is created and the quotas hold. Ended proposals keep their metadata for ever and count against the store ceiling | partial |

## Older copies and the clock

| Case | Control | Limit that remains |
|---|---|---|
| Old database put back | After a withdrawal commits, its ids are written to `<database>.withdrawn-committed` and to a mirror under the state directory. Every read hides what they name. Nothing is erased on their word, and a ledger line without a mark hides nothing, so a withdrawal in flight or failed changes no read | The withdrawn text stays in the old file. It comes back if both mark files are lost or replaced by older ones, or if the copy is put back after a process stopped between the COMMIT and the mark and before the next writable open. Withdrawals made before this change are marked at the next writable open. An earlier version of the program does not read the marks |
| Old proposal store put back | Ids, end states and times of ended proposals, never text, are written to `<proposals>.decided` and to a mirror. A pending row they name takes that state before anything is shown | It comes back if both are lost or replaced. A decision is recorded before its COMMIT, so one that fails there is still applied the next time |
| Clock set back | A pending proposal dated more than 60 s after the clock is shown as `CLOCK_BEHIND`. Its text is kept, it can be rejected, and it is pending again once the clock is past its date | A clock set back to a time after the proposal was made lengthens its life by as much as it was set back |

The approved specs are not edited here: SC-007 A5 and SC-008 describe neither these files nor `CLOCK_BEHIND`. An amendment for each is left to the operator.

No cycle contract in [cycles.md](../contracts/cycles.md) covers the threat tests or the changes they led to: there is no cycle or gate receipt, and nothing here claims G3.

## For the acceptance command

To be met by `proposals list`, `show`, `accept` and `reject` when they are built. None of this is built here.

- `show` must keep refusing a stored text that no longer matches its hash, also when the two lines of work are merged: it prints what the operator is asked to accept. The case `imitation: a proposal whose stored text no longer matches its hash is not shown` tests it.
- `list` must check the namespace and the principal of each proposal against the scope file, and so must the other three commands. The payload hash covers neither, so the values stored in a row are not proof of them.
- The hash does not cover `proposed_at` or `expires_at` either. `accept` must take only a proposal whose shown state is `PENDING`, so not one held as `CLOCK_BEHIND`.
- `accept` must not leave `ACCEPTED` in `<proposals>.decided` for a change that did not apply: the record is written before the COMMIT of the proposal store.
- A refusal of the main database (`DATABASE_OPEN_TO_OTHERS`, `DATABASE_EMPTIED`, `WITHDRAWAL_LEDGER_LINKED`) can be fixed by the operator: the proposal should stay pending, not end as `FAILED`.
- A command that withdraws should print the `WITHDRAWAL_MIRROR_NOT_WRITTEN` warning as `src/cli.ts` does.

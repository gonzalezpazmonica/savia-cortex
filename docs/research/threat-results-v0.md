# Threat tests v0: results

**Status:** result of 2026-12-24 on synthetic fixtures. Not a security assessment.

[`tests/threat_inventory.test.ts`](../../tests/threat_inventory.test.ts) tries each threat of the [threat model](../contracts/threat-model-v0.md). This page records the result on the tree that carries it. It replaces no row of the earlier [coverage matrix](threat-coverage-v0.md), which is a dated audit of an older commit.

A case whose name starts with `OPEN` is a threat that nothing stops. It asserts what happens today, so `npm test` passes on it and fails as soon as the behaviour changes. Passing is not protection. No case is skipped or marked `todo`.

States: **covered** (every case tried holds), **partial** (some hold, or the control has a stated limit), **open** (the protection is missing or not built).

| Threat | Result today | State |
|---|---|---|
| Note text that gives orders to the assistant | The text is returned as data; no MCP tool decides or writes records (three reads, two that only queue a proposal, one proposal status). `cortex_search` and `cortex_get` say that record text is untrusted data. That is a hint to the client: nothing can stop a client from obeying what it reads | partial |
| Mass proposals to hide a bad one | The pending quota holds and the first proposal stays listed. The review commands (`cortex proposals list` and `show`) have their own tests; this inventory does not try what a person notices on screen | partial |
| Proposal that imitates an approved one | A look-alike gets another hash; a reused key with other content is refused; a stored text that no longer matches its hash is not shown (fixed), and acceptance is bound to that hash. One altered row makes `proposals list` fail as a whole until it is rejected by id (pending, no case here) | partial |
| Files open to others | New files are owner-only and an open proposal store is refused. A main database that anyone, or a group other than the caller's own, can write is refused. Write access of the caller's own group, the directory and the ledgers are not checked. A disk that cannot express owner-only permissions is now refused | partial |
| Files changed by links | Linked proposal store refused. A withdrawal ledger that is a symbolic or hard link is not written through, and a dangling restore-lock link no longer blocks `restore` for ever. A linked mirror is not written; the CLI then warns `WITHDRAWAL_MIRROR_NOT_WRITTEN` and the withdrawal still applies, without its second copy. Links elsewhere in the path of the main database are followed | partial |
| Base or queue truncated half way | Cut in half, both fail with a typed error; a ledger cut mid-line stops the next withdrawal. An empty database file beside its ledger is refused, except by `restore`. A database file that is missing is started anew, and one emptied without a ledger beside it is served as new | partial |
| Two processes at once | Competing revocations apply once; a repeated key leaves one record. Restore locking and batches have their own tests | covered |
| Old copy put in its place | An old ledger is completed again, and `restore` has the watermark gate of SC-007 A5. An old database or proposal store put back by file copy is accepted, and so is a `restore` with a ledger and watermark that are both old (all three `OPEN`) | open |
| Clock set back | Withdrawals do not depend on the clock; a marked expiry stays. An identity seen as expired stays expired within one process, which matters for the MCP server; each CLI command is a new process and trusts the clock. Under a clock earlier than its creation a pending proposal keeps its state and its text is not shown (`CLOCK_BEHIND_PROPOSAL`). A clock set back to after the creation, past an expiry never observed, is not detected | partial |
| Cross-namespace disclosure | Another namespace finds, reads and exports nothing. No summaries, reranking or caches exist | covered |
| Revoked content reappears | Not through search, `get`, export or a rebuilt index. The same text observed or accepted again is a new record that search returns (both `OPEN`), and the database keeps an unkeyed hash that confirms a guessed text. See also the old-copy row | partial |
| Forged identity, approval, provenance or version | A caller cannot choose namespace, id or version. Provenance is what the client claims; bundles are hashed, not signed | partial |
| Retried requests duplicate a write | One record; other content under the same key is `CONFLICT`. No spend exists | covered |
| Provider fallback leaks data or costs | No provider exists. The check is static: no source file imports a network module or calls `fetch`; npm dependencies are not inspected | partial |
| Traversal, symlinks, SSRF, deserialization, archives | An edited bundle is refused and writes nothing; see the two link rows. Paths given by the operator are trusted; there is no URL fetch | partial |
| Logs or receipts expose text | An error carries no text, key or path; receipts are covered by `tests/threat_coverage.test.ts` | covered |
| Evaluator manipulation promotes a candidate | There is no evaluator and no promotion. A proposal is applied only by the local `proposals accept` command with the hash of what was shown; SC-008 states that an assistant with a shell as the same user can run it | open |
| Resource exhaustion | Oversized input is refused before a database is created and the quotas hold. Ended proposals keep their metadata for ever and count against the store ceiling | partial |

## Decisions left to the operator

Five cases stay open. None has a change that keeps the approved specs and published formats. [SC-014](../specs/SC-014-withdrawn-content-seen-again.md) is PROPOSED and states the decisions.

| Open case | Why it is not closed here | What is left for one person on their own computer |
|---|---|---|
| Withdrawn text observed or accepted again | Nothing keeps a mark of what was withdrawn that was made to be looked up, and refusing an `observe` changes SC-006 | Text withdrawn once can be stored again, by hand, by a batch or through an accepted proposal, with no warning |
| Old database put back | Reads would have to obey the ledger too. [SC-007 A5](../specs/SC-007-A5-withdrawal-manifest-restore.md) uses it for `restore` only, and a ledger line can outlive a withdrawal that failed to commit | Putting back an older copy of the database file, by hand or with a backup or sync tool, makes text withdrawn since then searchable again, also over MCP. Use `export` and `restore` to move or recover data |
| Old proposal store put back | The store has nothing outside itself to compare with | A proposal already decided can show up as pending again |
| Restore with an old ledger and watermark | Two old witnesses agree; detecting it needs a third one that no copy rolls back | Keep the latest watermark apart from backups. Restoring a whole backup elsewhere can bring back text withdrawn after it |

No cycle contract in [cycles.md](../contracts/cycles.md) covers the threat tests or the changes they led to: there is no cycle or gate receipt, and nothing here claims G3.

## For the acceptance command

To be met by `proposals list`, `show`, `accept` and `reject` when they are built. None of this is built here.

- `show` must keep refusing a stored text that no longer matches its hash, also when the two lines of work are merged: it prints what the operator is asked to accept. The case `imitation: a proposal whose stored text no longer matches its hash is not shown` tests it.
- `list` must check the namespace and the principal of each proposal against the scope file, and so must the other three commands. The payload hash covers neither, so the values stored in a row are not proof of them.
- The hash does not cover `proposed_at` or `expires_at` either. `show` refuses a pending proposal whose `proposed_at` is later than the clock (`CLOCK_BEHIND_PROPOSAL`); `accept` must refuse it too and leave it pending. A `list` that calls `show` for every proposal must handle that refusal per proposal, or one of them blocks the whole list.
- A refusal of the main database (`DATABASE_OPEN_TO_OTHERS`, `DATABASE_EMPTIED`, `WITHDRAWAL_LEDGER_LINKED`) can be fixed by the operator: the proposal should stay pending, not end as `FAILED`.
- A command that withdraws should print the `WITHDRAWAL_MIRROR_NOT_WRITTEN` warning as `src/cli.ts` does.

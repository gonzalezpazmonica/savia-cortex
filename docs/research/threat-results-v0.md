# Threat tests v0: results

**Status:** result of 2026-12-24 on synthetic fixtures. Not a security assessment.

[`tests/threat_inventory.test.ts`](../../tests/threat_inventory.test.ts) tries each threat of the [threat model](../contracts/threat-model-v0.md). This page records the result on the tree that carries it. It replaces no row of the earlier [coverage matrix](threat-coverage-v0.md), which is a dated audit of an older commit.

A case that does not hold is reported as `todo` by `npm test`. To make those cases count:

```sh
THREAT_CONTRACT=enforce node --experimental-strip-types --import ./tests/support/state_dir.ts --test tests/threat_inventory.test.ts
```

States: **covered** (every case tried holds), **partial** (some hold, or the control has a stated limit), **open** (the protection is missing or not built).

| Threat | Result today | State |
|---|---|---|
| Note text that gives orders to the assistant | The text is returned as data; no MCP tool decides or writes records (three reads, two that only queue a proposal, one proposal status). The read tools do not say that record text is untrusted (pending). Nothing can stop a client from obeying what it reads | partial |
| Mass proposals to hide a bad one | The pending quota holds and the first proposal stays listed. The review commands (`cortex proposals list` and `show`) have their own tests; this inventory does not try what a person notices on screen | partial |
| Proposal that imitates an approved one | A look-alike gets another hash; a reused key with other content is refused; a stored text that no longer matches its hash is not shown (fixed), and acceptance is bound to that hash. One altered row makes `proposals list` fail as a whole until it is rejected by id (pending, no case here) | partial |
| Files open to others | New files are owner-only and an open proposal store is refused. An existing main database open to others is used (pending) | partial |
| Files changed by links | Linked proposal store refused. A linked withdrawal ledger is no longer written through, and a dangling restore-lock link no longer blocks `restore` for ever (both fixed). Links elsewhere in the path of the main database are followed | partial |
| Base or queue truncated half way | Cut in half, both fail with a typed error; a ledger cut mid-line stops the next withdrawal. A database emptied to zero bytes is served as new (pending) | partial |
| Two processes at once | Competing revocations apply once; a repeated key leaves one record. Restore locking and batches have their own tests | covered |
| Old copy put in its place | An old ledger is completed again, and `restore` has the watermark gate of SC-007 A5. An old database or proposal store swapped in by file copy is accepted (both pending) | open |
| Clock set back | Withdrawals do not depend on the clock; a marked expiry stays. An identity seen as expired is valid again under an earlier clock, and a proposal is still pending under a clock earlier than its creation (both pending) | partial |
| Cross-namespace disclosure | Another namespace finds, reads and exports nothing. No summaries, reranking or caches exist | covered |
| Revoked content reappears | Not through search, `get`, export or a rebuilt index. See the old-copy row | partial |
| Forged identity, approval, provenance or version | A caller cannot choose namespace, id or version. Provenance is what the client claims; bundles are hashed, not signed | partial |
| Retried requests duplicate a write | One record; other content under the same key is `CONFLICT`. No spend exists | covered |
| Provider fallback leaks data or costs | No provider exists. The check is static: no source file imports a network module or calls `fetch`; npm dependencies are not inspected | partial |
| Traversal, symlinks, SSRF, deserialization, archives | An edited bundle is refused and writes nothing; see the two link rows. Paths given by the operator are trusted; there is no URL fetch | partial |
| Logs or receipts expose text | An error carries no text, key or path; receipts are covered by `tests/threat_coverage.test.ts` | covered |
| Evaluator manipulation promotes a candidate | There is no evaluator and no promotion. A proposal is applied only by the local `proposals accept` command with the hash of what was shown; SC-008 states that an assistant with a shell as the same user can run it | open |
| Resource exhaustion | Oversized input is refused and the quotas hold. Ended proposals keep their metadata for ever and count against the store ceiling | partial |

## Decisions left to the operator

Each pending case needs a change of contract or of behavior that this work does not decide: how record text is labelled for clients, whether a database open to others is refused, how an empty or older store is told apart from the right one, and what Cortex does with a clock it cannot trust.

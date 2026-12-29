# Savia Cortex

Cortex is an open source research and engineering project for building a cognitive architecture that can revise what it knows under human authority. It turns observations into claims that can be tested, claims into usable context, and that context into decisions that people can inspect and revise. The system is designed to preserve evidence, policies and decisions as models and providers change.

[Project status](#project-status) · [First release](docs/releases/v0.1.md) · [Roadmap](ROADMAP.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

## What Cortex is designed to do

Suppose a maintainer asks whether a component is ready to ship. Cortex would assemble the evidence it is allowed to use, cite the sources and show what is missing or disputed. A contradictory report could produce a proposed correction. After evaluation and explicit approval, Cortex would record the revised decision and why it changed. If a source were withdrawn, affected conclusions would be recomputed or withheld, including after a restore.

The first release will test this workflow against versioned notes and Savia Vaults alone, using the same synthetic cases and comparable budgets. The [evaluation protocol](docs/research/v0.1-evaluation.md) defines how to measure correct decisions, citations, abstentions and unauthorized effects.

```mermaid
flowchart LR
    O[Explicit observation] --> E[Evidence with provenance]
    E --> V[Context with support and dissent]
    V --> D[Decision with citations]
    E --> C[Proposed correction or procedure]
    C --> T[Independent evaluation]
    T --> H[Authorized human approval]
    H --> D
    W[Source withdrawal] --> R[Recompute or withhold affected views]
    D --> R
```

## Research orientation

Digital Brain was the conceptual starting point for Cortex. The research question is whether context can mature over time through governed correction, retain useful knowledge through disruptions, and renew that knowledge when its evidence or purpose changes. The design treats respect for rights, deliberate human authority, reasoned review and responsible use of resources as constraints on every operation.

The experimental model follows six observable properties: interaction, governance, independence, validity, refutability and renewal. Tensegrity is a research analogy for the balance between stability and correction. For example, two reports copied from one source supply one origin. When an origin is withdrawn, Cortex should keep a conclusion only if its remaining authorized evidence still supports it. The v0.1 evaluation probes that behavior. A separate experiment will compare reserve and redistribution with conventional invalidation. The protocol preserves competing hypotheses, independent checks and negative results, following the Hybrid Thinking approach from the founding work.

## Design principles

- **People grant authority.** An assistant can propose a revision. A separate evaluator checks it, and an authorized person decides whether it takes effect.
- **Evidence can be challenged.** Preserve dissent, distinguish when a fact applied from when Cortex learned about it, and abstain when support is insufficient.
- **Keep data portable.** The deterministic core targets offline operation, inspectable records and verified export and restore. Access limits and withdrawals also apply to indexes and derived views.
- **Use a model when it helps.** The core targets operation without a GPU, model weights or an inference account. External inference is optional at runtime and requires explicit permission for data, purpose and cost. The proposed release includes a real authorized operation on headless Linux.
- **Reuse tested components.** Savia Vaults is the preferred retrieval candidate, subject to standalone installation, isolation and recovery checks. Cortex is designed to run independently of the Savia workspace.
- **Integrate through open interfaces.** The first Model Context Protocol (MCP) transport is local stdio. External network exposure requires its own design and review.

## Architecture

TypeScript on Node.js is the current candidate for the core and MCP service because it aligns with the Vaults toolchain. The decision depends on a clean install, offline operation and process isolation. Python runs the repository checks today. See the [runtime and reuse decision](docs/adr/ADR-002-vaults-reuse.md).

```mermaid
flowchart TB
    U[Local client or assistant] --> M[MCP stdio]
    M --> C[Cortex core]
    H[Human operator channel] --> C
    C --> L[Canonical ledger and revocations]
    C --> S[Authorized search projection]
    S --> V[Savia Vaults candidate or reference backend]
    C --> I[Inference policy and budget]
    I --> A[Optional provider adapter]
    A --> P[Eligible subscription or authorized API]
```

The core checks access before selecting and ranking evidence. Search indexes are rebuildable projections. The record of claims, corrections, approvals and withdrawals stays local and portable. An inference response comes back as a candidate for review. The Model Context Protocol server serves Cortex clients. Provider calls and any future delegation through MCP sampling follow their own entitlement and data policies.

| Execution profile | Role in the project |
|---|---|
| Deterministic, offline | Required baseline for search, evidence, revocation, export and restore. |
| External on headless Linux | First release target for a cognitive operation without GPU, local model weights or embeddings. An eligible subscription or separately authorized API can supply inference. |
| Local CPU or accelerator | Optional adapters to qualify with their own measurements. |
| Hybrid or federated | Research candidates once the access, budget and recovery boundaries are verified. |

ChatGPT through Codex and Claude subscriptions are candidates to investigate through official integrations. Eligibility must be verified for the plan, intended use and operating mode. If an adapter loses connectivity or quota, Cortex should keep deterministic functions available, pause the affected work and preserve its receipts and jobs. See the [inference contract](docs/specs/SC-002-cir-entitlements-and-budgets.md).

## Project status

**Local reference preview.** The repository includes a TypeScript and SQLite CLI for synthetic observations, scoped search, withdrawal and snapshot restore. The current milestone is to compare the standalone Vaults interface with this reference backend. MCP, the complete decision workflow, provider qualification and release evaluation are pending. See the [local preview](docs/plans/reference-preview.md), [reuse decision](docs/adr/ADR-002-vaults-reuse.md) and [delivery plan](docs/plans/delivery.md).

## Work with the repository

Clone the repository with Git and use Python 3.9 or later for the local documentation and repository checks:

```sh
git clone https://github.com/gonzalezpazmonica/savia-cortex.git
cd savia-cortex
python3 scripts/validate_repo.py
```

The pull request workflow checks the description, changelog and proposed merge. A second workflow checks the default branch after integration. These checks cover the repository artifacts available today. Runtime acceptance belongs to the corresponding implementation slices.

### Operating notes for the CLI

- When another process holds the database write lock, a command waits up to 10 seconds and then fails with `{"error":"UNAVAILABLE"}`. It never retries without a limit and never reports success for a command that did not run.
- `CORTEX_DIAGNOSE=1` is optional and off by default. When set, an unexpected `UNAVAILABLE` adds a second stderr line `{"cause":{...}}` with the original SQLite or Node.js error. That line can expose internal messages, so enable it only while diagnosing.
- `CORTEX_RESTORE_WAIT_MS` (positive integer, default 10000) is the longest an operation waits for a running `restore`. `restore` holds an exclusive lock file `<database>.restore-lock` while it runs; every other open of the database waits for it and, past the deadline, fails with `{"error":"RESTORE_IN_PROGRESS","detail":...}`. The lock is always released, also when the restore fails; a lock left by a killed process is detected by its pid and removed, and an empty lock (killed between creating the file and writing its pid) is removed once it is older than 5 s. The read-only MCP server waits at most 3 s.
- Withdrawal ledger (SC-007 A1). Every revoke or withdrawal is appended to `<database>.withdrawn` (0600, required: if it cannot be written the withdrawal rolls back) and mirrored, best effort, to `$CORTEX_STATE_DIR/withdrawn/<sha256 of the real database path>.jsonl` (default `$XDG_STATE_HOME` or `~/.local/state`, under `savia-cortex`). The mirror lives outside the database directory so that losing the base together with its sibling ledger (`rm a.db*`) does not bring a withdrawn text back through `restore` of an older bundle. The mirror is created with the first withdrawal, not on open. A mirror that exists but cannot be read is ignored when opening and when withdrawing, but `restore` then fails closed (`UNAVAILABLE`), as it does for a corrupt ledger. An empty `CORTEX_STATE_DIR` counts as unset. If the state directory cannot be written, the Store still opens and withdraws, and only that extra protection is absent. The mirror holds the `namespace` and `id` of withdrawn records, is never pruned, and survives deleting the database: delete it with the database when you erase one (SC-007-A3 inventory). A new database created at the same real path inherits those withdrawals (harmless with UUID ids). Opening the same base through another mount point, or after losing the state directory too, does not find the mirror; restore then needs the ledger to be put back (see the restore gate below). A relative `XDG_STATE_HOME` is ignored, as the XDG specification says. `npm test` and the acceptance scripts set `CORTEX_STATE_DIR` to a temporary directory they remove, unless the caller already set a non-empty `CORTEX_STATE_DIR`.
- Database file checks. The CLI and the MCP server refuse a database that anyone, or a group other than your own, can write (`chmod 600` after checking it), and an empty database file beside its `<database>.withdrawn`. A ledger that has another hard link is not written. If the mirror is a symbolic or hard link it is not written either, and the CLI warns `WITHDRAWAL_MIRROR_NOT_WRITTEN`. Do not put back an older copy of the database file: use `export` and `restore` ([threat results](docs/research/threat-results-v0.md)).
- Restore gate ([SC-007 annex A5](docs/specs/SC-007-A5-withdrawal-manifest-restore.md)). `revoke` and `export` report a `watermark` (`<count>:<sha256>` of the withdrawn ids in ledger order). Keep the latest one apart from the database, the ledger and the backup. `restore` needs the ledger of the source, copied to `<database>.withdrawn` of the target before anything opens it, and `CORTEX_WITHDRAWAL_WATERMARK`; otherwise it fails with `UNAVAILABLE` and a `detail` that starts with a `WITHDRAWAL_*` code and says how to recover. This also applies to bundles exported before the gate existed. A ledger and a watermark that are both older than a withdrawal cannot be detected.
- Batch load ([SC-010](docs/specs/SC-010-batch-load.md)). `cortex batch <scope.json> <database>` adds and withdraws many records in one transaction, with the same keys and receipts as `observe` and `revoke`. It is a local command: MCP has no batch tool. See the [guide](docs/guides/local-claude-code.md#load-many-notes-or-replace-a-changed-document).
- `CORTEX_PROPOSALS_DB` (optional, a path) names the proposal store of [SC-008](docs/specs/SC-008-mcp-proposals.md), a database of its own that is not the main one. `search`, `find` and `read` read it to [mark a note that another one contradicts](docs/guides/pending-contradiction.md). `restore` ends as `FAILED` (`NAMESPACE_RESTORED`) the pending proposals of the restored namespace, once the restore has applied (a restore that fails validation ends none). `CORTEX_PROPOSAL_TTL_MS` (milliseconds, 60000 to 366 days, default 7 days) sets the lifetime of a new proposal; an invalid value is `INVALID_INPUT`. A path that is, links to or sits beside the main database as one of its files is refused with `INVALID_INPUT`, and the proposal file must be reserved to its owner (mode 0600). If the step after a successful restore fails, the restore stands and the command exits with an error. The MCP server publishes the proposal and status tools only when launched with `--proposals <path>` ([contract](docs/contracts/mcp-v0-proposals.md)). Nothing is recorded until the operator runs `cortex proposals accept` on their own computer; `proposals list`, `show` and `reject` complete the local channel. It does not stop an agent that can run commands as the operator.

## Documentation

| If you want to understand… | Start here |
|---|---|
| What v0.1 must demonstrate | [Release contract](docs/releases/v0.1.md) and [roadmap](ROADMAP.md) |
| How knowledge changes | [Revisable decisions and governed learning](docs/specs/SC-007-revisable-decisions.md) |
| What Cortex owns and reuses | [Modular core](docs/adr/ADR-001-modular-core.md) and [Vaults integration proposal](docs/adr/ADR-002-vaults-reuse.md) |
| How to try the local preview from Claude Code | [Use Cortex locally from Claude Code](docs/guides/local-claude-code.md) |
| How clients and models connect | [MCP contract](docs/contracts/mcp-v0.md) and [inference contract](docs/contracts/cir-v0.md) |
| How work and security are governed | [Execution contracts](docs/contracts/cycles.md) and [threat model](docs/contracts/threat-model-v0.md) |

## Contributing

Documentation corrections, implementation proposals and reproducible findings are welcome. Search existing issues and pull requests, use synthetic examples, and explain how someone else can verify the change. For code, agree on the relevant spec and acceptance criteria first. Follow the [contribution guide](CONTRIBUTING.md) for the pull request format and local preflight.

## License

Savia Cortex is released under the [MIT License](LICENSE). Third-party components retain their own licenses.

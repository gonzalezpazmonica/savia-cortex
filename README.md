# Savia Cortex

Cortex is a local memory of short notes that you and your assistant share, with your approval in between. You save notes from the terminal; an assistant connected through the Model Context Protocol (MCP) finds and reads them and, if you allow it, proposes new ones that enter only when you accept them. Cortex makes no network calls and uses no AI model unless you [set one up](docs/guides/language-model.md) to look for what to tidy or to propose notes from a text: then it sends only what you say yes to. It is a preview: use made-up data.

[What it does today](#what-cortex-does-today) · [Try it](#try-it-in-five-minutes) · [Not built yet](#not-built-yet) · [Roadmap](ROADMAP.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

## What Cortex does today

TypeScript on Node.js with its own SQLite store ([ADR-003](docs/adr/ADR-003-sqlite-fts5-store.md)).

| You want to | Terminal (`npm run cortex -- …`) | Assistant, over MCP |
|---|---|---|
| Check that it is there, or how full the backup is | `status` | `cortex_status`: whether it can propose, live notes, pending proposals and warnings |
| Save a note | `observe`, or `batch` for many | `cortex_propose_observe` |
| Propose notes from a text of work | `perceive`, with a model ([guide](docs/guides/perceive.md)) | — (they wait with the other proposals) |
| Find by words or a question | `find` | `cortex_find` |
| Find an exact piece of text | `search` | `cortex_search` |
| Read one note | `read` | `cortex_get` |
| Bring in a folder of Markdown notes | `import` ([guide](docs/guides/import-notes.md)) | — |
| Get what a task needs, in one reply | `context` | `cortex_context` |
| See what a claim rests on | `claims` (`explain`) | `cortex_explain` |
| Ask whether a saved rule may be used here and now ([guide](docs/guides/conditions-of-use.md)) | `usable` | `cortex_usable`, and `cortex_propose_link` to say what a note rests on |
| See what a corrected note said before | `proposals` (`history`) | `cortex_history` |
| Correct a note, keeping the old text as history | `batch` (`replaces`) | `cortex_propose_correct` |
| Withdraw a note, erasing its text and its history | `revoke`, or `batch` | `cortex_propose_revoke` |
| Say until when a note holds, or when to check it again, and answer when the day comes ([guide](docs/guides/review-dates.md)) | `review` (`list`, `propose`, `suggest`) | `cortex_propose_review`, and the optional dates of `cortex_propose_observe` and `cortex_propose_correct` |
| Ask what you know of a person, place or thing by any of its names ([guide](docs/guides/named-things.md)) | `nombres` | With `--names`, `cortex_about` and `cortex_propose_name` |
| Keep a few questions of your own to see that nothing was lost ([guide](docs/guides/control-questions.md)) | `controles` | With `--controls`, `cortex_control_check` and `cortex_control_propose` |
| Say yes or no to a proposal | `proposals` (`list`, `show`, `accept`, `reject`) | No tool: with `--form` Cortex asks you in the conversation ([guide](docs/guides/form-approval.md)). `cortex_proposal_status` only reports the outcome |
| Tidy: notes that repeat, contradict each other, can be joined or are out of date | `ordenar`, and `criterio` for a rule that you approve once | With `--tidy`, `cortex_tidy_search`, `cortex_tidy_batch`, `cortex_tidy_ask` and `cortex_tidy_undo` ([guide](docs/guides/tidy-in-conversation.md)); with `--criteria`, `cortex_criteria` and two more ([guide](docs/guides/criteria.md)) |
| Learn from what happened | `episodes`, `lessons` | With `--tidy`, the lessons that wait for your yes |
| Keep what you promised, or want to do, until it is time | `agenda` | — |
| Say what a note or a claim depends on, where it comes from, or what an inquiry has found | `depends`, `sources`, `research` | — |
| Back up and bring back | `export`, `restore`; in parts and with everything, `export-set`, `check-set`, `restore-set` ([guide](docs/guides/backup-sets.md)) | — |
| Know which notes are used | `uses` ([guide](docs/guides/use-counts.md)): counted on this machine only, used to order, never to hide | counted too |
| Know when two notes disagree | `search`, `find`, `context` and `read` say it, with `CORTEX_PROPOSALS_DB` ([guide](docs/guides/pending-contradiction.md)) | With `--proposals`, the same mark |
| Know whether the memory is sound | `check` | — |
| See what was asked and it did not know ([guide](docs/guides/unanswered-questions.md)) | `preguntas` | With `--questions`, `cortex_questions` |

The five proposal tools exist only when the server is started with `--proposals`. No tool saves, tidies or sends anything without your yes.

- **`find` is PROVISIONAL, not accepted.** Its first version failed its acceptance exam: 55.6 % (25 of 45) against a threshold of 70 % ([exam](docs/research/sc009-exam.md)). It matches words, not meaning, so no result does not prove that nothing is stored. The tool description tells the assistant to ask it first and to retry with other words.
- **A withdrawn note is not returned**, also after restoring an older backup if you keep the withdrawal ledger and its watermark (see [below](#operating-notes-for-the-cli)). Saving the same text again stops until you name the withdrawn record; a reworded text is not recognised ([SC-014](docs/specs/SC-014-withdrawn-content-seen-again.md)).
- **The approval does not stop an assistant that can run commands as you.** It could run `accept`, or `observe`, itself ([SC-008](docs/specs/SC-008-mcp-proposals.md)).
- **It has not been shown to be better than plain files.** Two measurements, on [search](research/prototypes/busqueda-asistida/RESULTADOS.md) and on [using retired facts](research/prototypes/confianza/RESULTADOS.md), found no advantage for Cortex.

A [phone page demo](docs/guides/phone-demo.md) shows invented proposals and touches no memory.

## Try it in five minutes

You need Linux x86-64, Git and Node.js 22.16.0 or later. Everything below is made-up data.

```sh
git clone https://github.com/gonzalezpazmonica/savia-cortex.git
cd savia-cortex
npm ci --ignore-scripts
bash scripts/install_local.sh --home ~/cortex-demo --principal demo-operator --namespace demo --proposals
```

Save a note and find it with a question:

```sh
printf '%s\n' '{"source_ref":"fixture:garden","observed_at":"2026-11-28T12:00:00Z","text":"The demo greenhouse is watered on Tuesdays and Fridays.","idempotency_key":"demo-1"}' |
  npm run --silent cortex -- observe ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
printf '%s\n' '{"query":"when is the greenhouse watered?","limit":5}' |
  npm run --silent cortex -- find ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

The answer to `find` has one hit with its `record_id` and no text: an assistant sees its first line and reads the text with `cortex_get`.

To use it from Claude Code, run the `claude mcp add` line that the install script printed, then ask: *When is the demo greenhouse watered?* Ask it to remember something and it leaves a proposal. See and decide it in your terminal with `proposals list`, `show` and `accept`. The install script printed the full `proposals list` line; the proposal store appears the first time Claude Code starts the server.

Claude Code has been tried only with the tools that read, without an interactive screen; proposing from a conversation has not been tried ([guide](docs/guides/local-claude-code.md), step by step). What your assistant reads with these tools reaches its model provider.

## Not built yet

None of this works today.

- A separate evaluator that checks each proposal before a person decides.
- Weighing dissent among several people. A claim (`src/claims.ts`) counts its supports and names the notes against it, and stops being a conclusion when it loses support; nothing decides who is right.
- Saving a claim, an episode, a source or a commitment from the conversation: only the terminal does.
- Governed learning, a general adapter for external inference, and the [v0.1 release](docs/releases/v0.1.md) evaluation.
- An interface for people who do not use a terminal.

The order of work is in the [roadmap](ROADMAP.md) and the [Digital Brain plan](docs/plans/digital-brain.md) (in Spanish).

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
- Withdrawal ledger (SC-007 A1). Every revoke or withdrawal is appended to `<database>.withdrawn` (0600, required: if it cannot be written the withdrawal rolls back) and mirrored, best effort, to `$CORTEX_STATE_DIR/withdrawn/<sha256 of the real database path>.jsonl` (default `$XDG_STATE_HOME` or `~/.local/state`, under `savia-cortex`). The mirror lives outside the database directory so that losing the base together with its sibling ledger (`rm a.db*`) does not bring a withdrawn text back through `restore` of an older bundle. The mirror is created with the first withdrawal, not on open. A mirror that exists but cannot be read is ignored when opening and when withdrawing, but `restore` then fails closed (`UNAVAILABLE`), as it does for a corrupt ledger. An empty `CORTEX_STATE_DIR` counts as unset. If the state directory cannot be written, the Store still opens and withdraws, and only that extra protection is absent. The mirror holds the `namespace` and `id` of withdrawn records, is never pruned, and survives deleting the database: delete it with the database when you erase one (SC-007-A3 inventory). A new database created at the same real path inherits those withdrawals (harmless with UUID ids). Opening the same base through another mount point, or after losing the state directory too, does not find the mirror; restore then needs the ledger to be put back (see the restore gate below). A relative `XDG_STATE_HOME` is ignored, as the XDG specification says. `npm test` and the acceptance scripts set `CORTEX_STATE_DIR` to a temporary directory they remove, unless the caller already set a non-empty `CORTEX_STATE_DIR` under the temporary directory.
- Database file checks. The CLI and the MCP server refuse a database that anyone, or a group other than your own, can write (`chmod 600` after checking it), and an empty database file beside its `<database>.withdrawn`. A ledger that has another hard link is not written. If the mirror is a symbolic or hard link it is not written either, and the CLI warns `WITHDRAWAL_MIRROR_NOT_WRITTEN`. Do not put back an older copy of the database file: use `export` and `restore` ([threat results](docs/research/threat-results-v0.md)).
- Restore gate ([SC-007 annex A5](docs/specs/SC-007-A5-withdrawal-manifest-restore.md)). `revoke` and `export` report a `watermark` (`<count>:<sha256>` of the withdrawn ids in ledger order). Keep the latest one apart from the database, the ledger and the backup. `restore` needs the ledger of the source, copied to `<database>.withdrawn` of the target before anything opens it, and `CORTEX_WITHDRAWAL_WATERMARK`; otherwise it fails with `UNAVAILABLE` and a `detail` that starts with a `WITHDRAWAL_*` code and says how to recover. This also applies to bundles exported before the gate existed. A ledger and a watermark that are both older than a withdrawal cannot be detected.
- Batch load ([SC-010](docs/specs/SC-010-batch-load.md)). `cortex batch <scope.json> <database>` adds and withdraws many records in one transaction, with the same keys and receipts as `observe` and `revoke`. It is a local command: MCP has no batch tool. See the [guide](docs/guides/local-claude-code.md#load-many-notes-or-replace-a-changed-document).
- `CORTEX_PROPOSALS_DB` (optional, a path) names the proposal store of [SC-008](docs/specs/SC-008-mcp-proposals.md), a database of its own that is not the main one. `search`, `find` and `read` read it to [mark a note that another one contradicts](docs/guides/pending-contradiction.md). `restore` ends as `FAILED` (`NAMESPACE_RESTORED`) the pending proposals of the restored namespace, once the restore has applied (a restore that fails validation ends none). `CORTEX_PROPOSAL_TTL_MS` (milliseconds, 60000 to 366 days, default 7 days) sets the lifetime of a new proposal; an invalid value is `INVALID_INPUT`. A path that is, links to or sits beside the main database as one of its files is refused with `INVALID_INPUT`, and the proposal file must be reserved to its owner (mode 0600). If the step after a successful restore fails, the restore stands and the command exits with an error. The MCP server publishes the proposal and status tools only when launched with `--proposals <path>` ([contract](docs/contracts/mcp-v0-proposals.md)). Nothing is recorded until the operator runs `cortex proposals accept` on their own computer or, with `--form`, says yes in the form; `proposals list`, `show` and `reject` complete the local channel. It does not stop an agent that can run commands as the operator.

## Where Cortex is going

The rest of this section and the two that follow describe the design, not what runs today.

Suppose a maintainer asks whether a component is ready to ship. Cortex would assemble the evidence it is allowed to use, cite the sources and show what is missing or disputed. A contradictory report could produce a proposed correction. After evaluation and explicit approval, Cortex would record the revised decision and why it changed. If a source were withdrawn, affected conclusions would be recomputed or withheld, including after a restore.

The first release is meant to test this workflow against versioned notes and Savia Vaults alone, using the same synthetic cases and comparable budgets. The [evaluation protocol](docs/research/v0.1-evaluation.md) defines how to measure correct decisions, citations, abstentions and unauthorized effects.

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

- **People grant authority.** An assistant can propose a revision and an authorized person decides whether it takes effect. A separate evaluator is planned.
- **Evidence can be challenged.** The design preserves dissent, distinguishes when a fact applied from when Cortex learned about it, and abstains when support is insufficient.
- **Keep data portable.** The deterministic core targets offline operation, inspectable records and verified export and restore. Access limits and withdrawals also apply to indexes and derived views.
- **Use a model when it helps.** The core runs without a GPU, model weights or an inference account. External inference is to be optional and to require explicit permission for data, purpose and cost.
- **Reuse tested components.** Cortex owns its store ([ADR-003](docs/adr/ADR-003-sqlite-fts5-store.md), which supersedes the [Vaults proposal](docs/adr/ADR-002-vaults-reuse.md)) and is designed to run independently of the Savia workspace.
- **Integrate through open interfaces.** MCP runs over local stdio. External network exposure requires its own design and review.

## Target architecture

The target architecture. The core, the MCP server over stdio, the store and the human operator channel exist; inference and the provider adapter do not.

```mermaid
flowchart TB
    U[Local client or assistant] --> M[MCP stdio]
    M --> C[Cortex core]
    H[Human operator channel] --> C
    C --> L[Canonical ledger and revocations]
    C --> S[Authorized search projection]
    S --> V[SQLite FTS5 index]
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

## Documentation

| If you want to understand… | Start here |
|---|---|
| What v0.1 must demonstrate | [Release contract](docs/releases/v0.1.md) and [roadmap](ROADMAP.md) |
| How knowledge changes | [Revisable decisions and governed learning](docs/specs/SC-007-revisable-decisions.md) |
| What Cortex owns and reuses | [Modular core](docs/adr/ADR-001-modular-core.md) and [store decision](docs/adr/ADR-003-sqlite-fts5-store.md) |
| How to use it from Claude Code, step by step | [Use Cortex locally from Claude Code](docs/guides/local-claude-code.md) |
| How clients and models connect | [MCP contract](docs/contracts/mcp-v0.md) and [inference contract](docs/contracts/cir-v0.md) |
| How work and security are governed | [Execution contracts](docs/contracts/cycles.md) and [threat model](docs/contracts/threat-model-v0.md) |

## Contributing

Documentation corrections, implementation proposals and reproducible findings are welcome. Search existing issues and pull requests, use synthetic examples, and explain how someone else can verify the change. For code, agree on the relevant spec and acceptance criteria first. Follow the [contribution guide](CONTRIBUTING.md) for the pull request format and local preflight.

## License

Savia Cortex is released under the [MIT License](LICENSE). Third-party components retain their own licenses.

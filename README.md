# Savia Cortex

Cortex is an open source project for building an evidence ledger for decisions. Its goal is to let a person see why a recommendation was made, revisit it when the evidence changes, and verify that withdrawn information stays out of future answers.

[Project status](#project-status) · [First release](docs/releases/v0.1.md) · [Roadmap](ROADMAP.md) · [Contribute](CONTRIBUTING.md) · [MIT license](LICENSE)

## What Cortex is designed to do

Suppose a maintainer asks whether a component is ready to ship. Cortex would assemble the evidence it is allowed to use, cite the sources and show what is missing or disputed. A contradictory report could produce a proposed correction. After evaluation and explicit approval, Cortex would record the revised decision and why it changed. If a source were withdrawn, affected conclusions would be recomputed or withheld, including after a restore.

The first release will test this workflow against versioned notes and Savia Vaults alone, using the same synthetic cases and comparable budgets. The [evaluation protocol](docs/research/v0.1-evaluation.md) defines how to measure correct decisions, citations, abstentions and unauthorized effects.

## Design principles

- **People grant authority.** An assistant can propose a revision. A separate evaluator checks it, and an authorized person decides whether it takes effect.
- **Evidence can be challenged.** Preserve dissent, distinguish when a fact applied from when Cortex learned about it, and abstain when support is insufficient.
- **Keep data portable.** The deterministic core targets offline operation, inspectable records and verified export and restore. Access limits and withdrawals also apply to indexes and derived views.
- **Use a model when it helps.** The core targets operation without a GPU, model weights or an inference account. External inference is optional at runtime and requires explicit permission for data, purpose and cost. The proposed release includes a real authorized operation on headless Linux.
- **Reuse tested components.** Savia Vaults is the preferred retrieval candidate, subject to standalone installation, isolation and recovery checks. Cortex is designed to run independently of the Savia workspace.
- **Integrate through open interfaces.** The first Model Context Protocol (MCP) transport is local stdio. External network exposure requires its own design and review.

## Project status

**Design and specifications.** The repository currently ships documentation, schemas and delivery checks. Runtime implementation, provider qualification and release evaluation are pending. The current milestone is to compare the standalone Vaults interface with a small reference backend using synthetic fixtures. See the [reuse decision](docs/adr/ADR-002-vaults-reuse.md) and [delivery plan](docs/plans/delivery.md).

## Work with the repository

Clone the repository with Git and use Python 3.9 or later for the local documentation and repository checks:

```sh
git clone https://github.com/gonzalezpazmonica/savia-cortex.git
cd savia-cortex
python3 scripts/validate_repo.py
```

The pull request workflow checks the description, changelog and proposed merge. A second workflow checks the default branch after integration. These checks cover the repository artifacts available today. Runtime acceptance belongs to the corresponding implementation slices.

## Documentation

| If you want to understand… | Start here |
|---|---|
| What v0.1 must demonstrate | [Release contract](docs/releases/v0.1.md) and [roadmap](ROADMAP.md) |
| How knowledge changes | [Revisable decisions and governed learning](docs/specs/SC-007-revisable-decisions.md) |
| What Cortex owns and reuses | [Modular core](docs/adr/ADR-001-modular-core.md) and [Vaults integration proposal](docs/adr/ADR-002-vaults-reuse.md) |
| How clients and models connect | [MCP contract](docs/contracts/mcp-v0.md) and [inference contract](docs/contracts/cir-v0.md) |
| How work and security are governed | [Execution contracts](docs/contracts/cycles.md) and [threat model](docs/contracts/threat-model-v0.md) |

## Contributing

Documentation corrections, implementation proposals and reproducible findings are welcome. Search existing issues and pull requests, use synthetic examples, and explain how someone else can verify the change. For code, agree on the relevant spec and acceptance criteria first. Follow the [contribution guide](CONTRIBUTING.md) for the pull request format and local preflight.

## License

Savia Cortex is released under the [MIT License](LICENSE). Third-party components retain their own licenses.

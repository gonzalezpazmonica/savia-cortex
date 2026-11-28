# Savia Cortex

Savia Cortex is an independent, model-agnostic cognitive system for managing evidence-backed knowledge and proposing changes under explicit human authority.

> Bootstrap status: design and contracts only. No runtime implementation or acceptance gate is claimed complete.

## First principles

- Persistent, inspectable data remains usable without Savia or a model provider.
- Deterministic retrieval, access checks, revocation, export and restore are core capabilities.
- Model output is untrusted input and never grants authority.
- Learning produces versioned candidates. Promotion requires independent evaluation and an explicit approval.
- Network egress, paid inference, provider subscriptions, deployment and access to private data require separate authorization.
- MCP is a first-class interface; stdio is the initial transport target. Remote HTTP is out of scope until its security contract is approved.

## Status

The founding brief is maintained outside this repository. This repository contains project requirements and proposed technical contracts. Radar claims, provider eligibility and dependency licenses remain unverified until recorded with primary evidence.

## Documentation

- [Execution contract](docs/contracts/execution-contract.md)
- [First release](docs/releases/v0.1.md)
- [Roadmap](ROADMAP.md)
- [Delivery plan](docs/plans/delivery.md)
- [Cycle contracts](docs/contracts/cycles.md)
- [Bootstrap specification](docs/specs/SC-001-bootstrap.md)
- [Architecture decision record](docs/adr/ADR-001-modular-core.md)
- [CIR contract](docs/contracts/cir-v0.md)
- [MCP contract](docs/contracts/mcp-v0.md)
- [Threat model](docs/contracts/threat-model-v0.md)

## Development

The initial CI workflow validates JSON documents and repository hygiene on pull requests. Runtime tests will be added with the first implementation slice. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE).

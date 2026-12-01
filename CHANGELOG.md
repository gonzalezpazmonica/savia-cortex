# Changelog

## Unreleased

- Initial design baseline: execution boundaries, proposed specifications, contracts, roadmap and pull-request workflow.
- No runtime implementation or gate completion is claimed.
- Define the v0.1 gates, governed decision revision, reuse strategy and comparative evaluation.
- Add Cortex PR preflight and default branch smoke checks.
- Add a TypeScript and SQLite reference CLI for synthetic observations, scoped search, withdrawal and snapshot restore.
- Expose scoped status and search through a local, read-only MCP stdio server.
- CI: run `npm ci` and `npm test` in a separate `cortex-tests` job on Node.js 22.16.0 (floor) and 22.23.3, so a failing PR preflight no longer skips the suite.

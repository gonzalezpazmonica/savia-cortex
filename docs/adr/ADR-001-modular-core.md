# ADR-001 — Modular core with explicit ports

**Status:** PROPOSED · **Date:** 2026-11-28

## Context

Cortex must be standalone and support deterministic operation without local models, GPU, Savia or mandatory cloud services. Provider, storage and transport choices are not validated by the mandate alone.

## Decision proposed

Start as a modular monolith with a small domain core and explicit ports for storage, retrieval, inference, authorization, evaluation and events. Keep MCP as an adapter. Treat local and external providers as optional adapters. Keep canonical records separate from rebuildable indexes and receipts.

## Consequences

- Fewer deployment and consistency boundaries during the first slice.
- Interfaces permit later replacement but do not prove portability or security.
- Avoid premature microservices and mandatory vector infrastructure.
- SQLite/FTS5, Vaults reuse and specific model harnesses remain unresolved candidates pending G0 evidence.

## Revisit when

Measured isolation, scale, availability or operational needs cannot be met inside the modular process, and a migration/rollback plan is available.

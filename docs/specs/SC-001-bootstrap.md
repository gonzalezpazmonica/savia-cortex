# SC-001 — Governed deterministic knowledge core

**Status:** PROPOSED · **Version:** 0.1 · **Implementation:** none

## Goal

Provide a standalone service that stores and retrieves versioned, evidence-linked knowledge while preserving scope, temporal validity, revocation and human authority.

## Non-goals

No consciousness or agency claims; no autonomous policy changes; no hidden surveillance; no required LLM, GPU, cloud, vector database, Savia installation or multi-user public service in the first slice.

## Domain records

Every persisted record has a stable identifier, schema version, namespace, provenance, actor reference, observed time, valid-time interval where applicable, sensitivity, purpose, lifecycle state and integrity metadata. The core distinguishes observations, claims, evidence references, conflicts, procedures, candidate changes, evaluations, approvals, revocations, jobs and receipts. Missing dates and missing evidence remain explicit unknowns.

## Invariants

1. Authorization is checked before retrieval, ranking, explanation and export.
2. Revoked or superseded content cannot re-enter through derived summaries or indexes.
3. Model output is a candidate and cannot mutate canonical knowledge or policy by itself.
4. A write with stale `expected_version` fails without partial mutation.
5. Repeated requests with the same idempotency key and payload do not duplicate committed effects.
6. Indexes are reconstructible and never the sole canonical record.
7. Offline deterministic mode supports storage, lexical retrieval, revocation, export and restore.
8. Every inference call is bounded by a declared purpose, data policy, deadline and budget.

## Acceptance scenarios

- Given two namespaces with identical terms, when a principal queries one, then no result, count or citation reveals the other.
- Given a claim is revoked, when lexical, relational, cached and derived retrieval are performed, then the claim and dependent summaries are excluded or marked unusable according to the revocation contract.
- Given a stale version is proposed, when committed, then the operation returns `STALE_VERSION` and leaves canonical state unchanged.
- Given no inference provider is configured, when the service starts, then deterministic operations remain available and no network request is made.
- Given an export is restored into a clean instance, when integrity verification runs, then record hashes and declared relations match the manifest.

## Initial storage candidate

SQLite with FTS5 is a candidate baseline, not a selected dependency. Compare with a simple JSONL/Markdown representation and Vaults interfaces at G0. Selection requires a decision record, portability check and license review.

## Verification plan

Use synthetic fixtures. Cover access isolation, temporal queries, revocation closure, stale writes, idempotency, crash recovery, export/import and zero-network behavior. Record command, environment, commit, test result and limitations. No acceptance is claimed until executed.

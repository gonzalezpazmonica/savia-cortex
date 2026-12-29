# SC-027 annex A1 — Seeing what waits for attention

**Status:** PROPOSED. Code with its tests, not reviewed; no acceptance is claimed. It adds to [SC-027](SC-027-prospective-memory.md) and to the `start` step of [SC-010 annex A3](SC-010-A3-start-read.md). Contracts: [agenda-v0](../contracts/agenda-v0.md), [read-v1](../contracts/read-v1.md).

## What changes

- `cortex agenda due`: what is due, expiring within 7 days, expired and open, no longer checkable, and the claims that lost support. Each says what changed, the most urgent first.
- The `start` step can carry an `attention` section with its own byte budget, and, given the path of the proposal store, how many proposals wait for a yes. A `due` step gives the whole list.
- `cortex agenda defer` puts one petition off until a date. A new change asks again.
- One new table, `agenda_deferrals`, made by the first deferral, holds identifiers, dates and digests of what had changed; no text. The database number does not change.

## Why

A session starts without knowing that something it depended on has changed, unless somebody remembers to ask. It is worked out on reading, so there is no background process, no message and no model, and reading writes nothing.

Asking for attention is not asking to act: every reply says that it authorises nothing and carries no command. A withdrawal is told only as something that cannot be checked, without the note or how many.

## What is lost, and limits

- Nothing is said until something is read.
- A claim whose sources are of several projects is listed only when no project is asked.
- Several changes of one petition are one entry. Two intentions that depend on the same note each say it.
- A withdrawn condition leaves the whole intention `unchecked`, hiding that another one is met (as in SC-027).
- A deferral is not carried by `export`, and an earlier version of Cortex ignores it.
- The count of proposals is of one principal: that of the scope file used to read.

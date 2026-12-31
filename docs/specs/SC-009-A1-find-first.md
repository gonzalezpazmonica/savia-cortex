# SC-009-A1 — The assistant asks `cortex_find` first

**Status:** PROPOSED (2026-12-25). The operator decides by merging or not. It accepts no criterion of SC-009 and lowers no threshold.

## What changes

1. **Tool descriptions** (`src/mcp_schema.ts`). `cortex_find` is to be used first; when nothing fits, the assistant retries with other words (synonyms, fewer words, singular or plural) before saying it is not stored; it reads a hit with `cortex_get` before answering and says "no lo tengo" when none holds the answer. `cortex_search` is for literal text only. This replaces "`cortex_search` stays the default" of the [decision of 2026-12-24](../contracts/receipts/SC-009-provisional.md), for what an assistant is told. No command changes.
2. **Figures in the description.** `cortex_find` keeps PROVISIONAL, not accepted, with the result of the exam it failed (55.6 % against 70 %, first version). The figures of the later measurement on already used questions leave the description; they stay in the [contract](../contracts/mcp-v0.md#cortex_find), the guide and the receipt. Amended by [SC-003-A1](SC-003-A1-server-instructions.md): the description now carries no figure at all, the 55.6 % included.
3. **`cortex_status`** (SC-008, [proposal contract](../contracts/mcp-v0-proposals.md)). A server launched with `--proposals` publishes and returns `mode: "reference-read-propose"`. Without it, nothing changes: `reference-read-only`. The schema version stays `"1"`: the reply keeps its shape and the published output schema of each launch names its own value.

## Why

With four ordinary words, `cortex_search` finds nothing that `cortex_find` would, and an assistant that stops at the first empty answer says a stored note is missing. So the assistant asks `cortex_find` first and, when nothing fits, rewords: an empty answer to one wording does not show that the note is missing. A server that can propose was calling itself read-only.

## What is lost

- A search that failed its exam is now the one an assistant is told to use. It can rank a wrong note first; reading it with `cortex_get` is the only guard the description asks for.
- Retries cost more calls and more of the person's model usage.
- The description no longer shows that `find` also missed the Spanish and no-answer thresholds.
- A client that expects `reference-read-only` from a server with `--proposals` must accept the new value.
- [SC-016](SC-016-assisted-search.md) compared another text: its figures are not evidence for this one. Whether an assistant follows these words has not been measured.

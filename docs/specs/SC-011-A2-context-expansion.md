# SC-011 annex A2 — What the chosen elements rest on, in the same packet

**Status:** PROPOSED. It would amend [annex A1](SC-011-A1-work-context.md). The code is on the same branch; merging it is the decision. It marks no criterion as met. The contract is [`context-v0`](../contracts/context-v0.md#expansion).

## Why

A claim or a note names what supports it and what it rests on, but its text is there only if it shares words with the intent. A task that depends on an exception receives the rule and not the note that makes the exception. Asking for each one with `layer` `source` does not apply the project of the packet, and each `snapshot` describes only its own reply.

## What it changes

An optional field `expand` of `card` and `summary`, off by default: one round over support and conditions, at most 16 elements, in the same snapshot and with the same rules. Added elements say where they came from (`expanded_from`) and `coverage.expansion` counts them. `cortex_context` takes the field and moves to schema version `"4"`.

## Choices to confirm

- `other_project` tells that something referred to exists outside the asked project. The initial set says nothing of that.
- An element disputed from another project is not brought. The initial set gives such a note without the dispute (annex A1, "What is lost").
- `kinds` does not apply to what is added.
- A second round is not followed: a condition of a condition stays a reference.

## Acceptance cases

In `tests/context.test.ts` (the exception that only arrives with `expand`, and more conditions than fit) and `tests/context_expand.test.ts` (one test for each filter). The sweep over withdrawn content of `tests/brain_full_cycle.test.ts` includes the expanded request.

# SC-018 — A permit for what leaves for a language model

**Status:** PROPOSED (2026-12-28). Implementation: `src/egress*.ts`; contract: [egress-v0](../contracts/egress-v0.md); tests: `tests/egress.test.ts`. **Depends on:** [SC-006](SC-006-deterministic-first-slice.md) (withdrawal), [SC-014](SC-014-withdrawn-content-seen-again.md) (marks), [SC-010 annex A2](SC-010-A2-batch-read.md) (`list` by project).

## What changes

Cortex may get an optional language model. Before anything can talk to it, this adds what decides which notes may leave: a configuration file per person (no file: nothing leaves), an allow list of projects, a notice with the whole list and a yes tied to it, a receipt in two parts and caps per delivery and per month. It adds `cortex salida aviso` and `cortex salida recibos`. It opens no network, reads no key, changes no note and no table, and no existing command behaves differently.

## Why

A note that was sent cannot be taken back. So the default is that nothing leaves, what is allowed is named (by project), the person sees the exact texts before, and a withdrawn text is not sent even if a copy of it is still current. A yes to a notice is not a yes to whatever the memory holds a minute later.

## What is lost

- Notes without a project never leave: they have to be given one.
- Any change to a listed note, a new note in an allowed project or a change of configuration voids the yes. A person who saves while deciding has to look again.
- Without the withdrawal key, or with a ledger line that cannot be read, nothing leaves although Cortex still reads.
- While a delivery or a notice goes over the notes, a write to the database waits, and fails as busy past 10 s. That is what keeps a withdrawal from being committed between the last look and the handover.
- A yes is good once. Whoever sends again has to look at a new notice, also after a delivery that failed.
- A database in WAL mode lets nothing leave: there a reader holds back no withdrawal.
- Failed deliveries count their estimate against the month, and a lock left by a cut has to be deleted by hand.
- The permit does not act on what an assistant reads through MCP, which already goes to its provider. Making it act there is a separate decision.

## Not decided here

Which model, how it is examined, what it may propose and how the yes is asked on screen.

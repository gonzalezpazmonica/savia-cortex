# SC-023 — Finding with a model what the rules do not see

**Status:** PROPOSED. The code is on the same branch; merging it is the decision. It marks no criterion as met. **Depends on:** [SC-019](SC-019-tidy-tray.md), [SC-020](SC-020-tidy-rules.md), [SC-018](SC-018-egress-permit.md), [SC-022](SC-022-model-inside.md).

## Why

The rules find notes with almost the same words. Two that say the same in other words, that contradict each other, or where a later one replaces a fact need somebody who understands them.

## What changes

- **`cortex ordenar buscar --con-modelo`** asks the model of the person about pairs of notes and leaves proposals in the tray. Without the option nothing changes. How: [the contract](../contracts/tidy-v0.md#asking-a-model-srctidy_modelts).
- **Which pairs is decided here, with rules**: each note with its five most alike of its project. The summary says how many were compared of how many possible.
- **Only what the exam allows.** A newer fact is a contradiction, so it needs that part passed.
- **One yes for a pass**, to a notice with every note that may leave, given with its fingerprint. Each call still leaves by the way out on its own.
- **A note with a withdrawn text inside does not leave**, also when it is withdrawn between two calls. The way out gets one more question that its caller can ask in the last look.
- **The person chooses.** Of the same idea, which one to keep. Of a contradiction, the first, the second, both or neither, with nothing marked; a later date is only a date.
- **Who and where from**: keeping one of two is not proposed between two persons or an unknown one. A contradiction between them is shown with both. Two notes of one source against a third are said to be one support.
- **Nothing is asked twice** while the notes do not change. A pass that is cut goes on in the next one. A kind refused more than half of the time over ten answers is not offered any more.

## Cost

For 87 notes of about 2 KB, measured on invented notes with a made-up model: 322 pairs of 3741. If every pair is a no at the first call, which is the usual case, 644 calls and about 1 million tokens. At most, 3864 calls and about 6 million. They are estimates (bytes divided by three) and do not count the reply, nor what a program adds of its own. The caps split it into several passes, each with its own yes.

## What is lost, and limits

- A pair that is not among the five most alike is not seen. Words are compared, so two notes that share none are chosen last.
- A withdrawn text is recognised whole. A sentence of a longer withdrawn note, or a reworded one, is not.
- Looking for withdrawn texts inside a note takes about a second of processor for 2 KB. It is done once, and again after any withdrawal.
- A yes covers the pass: withdrawing or adding another note meanwhile does not stop it, but no note that was not in the notice leaves.
- The words that only one note has are found by comparing whole words, so a plural is pointed at too. A change of order («Ana debe a Luis», «Luis debe a Ana») or of most small words is not seen, and the card tells the person to read both notes.
- A card that waits is still shown if a text it holds is withdrawn later in another note, until the next search takes it out.
- That two notes are one support is only said of notes that wait in the tray and name the same source.
- A kind that was refused comes back only with another model.
- The exam is a sieve: a model that passed it can still be wrong about real notes.

Tests: `tests/tidy_model.test.ts`.

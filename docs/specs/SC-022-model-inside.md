# SC-022 — A language model inside Cortex, examined first

**Status:** PROPOSED (2026-12-28). Implementation: `src/model_client.ts`, `src/model_exam.ts`, `src/model_cli.ts`; contracts: [cir-v0](../contracts/cir-v0.md#reaching-a-model), [egress-v0](../contracts/egress-v0.md); tests: `tests/model_client.test.ts`, `tests/model_exam.test.ts`. **Depends on:** [SC-018](SC-018-egress-permit.md).

## What changes

- Cortex can ask an optional language model about two notes: whether they say the same, or contradict each other. By default there is none.
- The provider is a program that the person already has with its session started (`orden`), or a server of this machine (`local`). This replaces the provider with an access key of SC-018, and its two fields for naming the key. Cortex handles no credential.
- Caps count calls and size, per pass and per month.
- `cortex modelo examinar` examines the model with invented pairs after a yes; `cortex modelo ver` says what it may propose. Nothing proposes yet.
- A yes is good once, to the exam or to a delivery (SC-018 accepted it again). A database in WAL mode lets no note leave.
- A process started by the model during a call cannot use any Cortex command or its MCP server.

## Why

Many people have a subscription and a command-line program, not an API key, and a key would be one more secret to keep. Small models that were tried answered "contradiction" to almost everything, which would bury the person in false alarms; so a model earns each kind of proposal, and loses it when anything that was examined changes. The guarantees do not rest on the model: it can answer yes or no and nothing else, and what reaches it cannot open the memory.

## What is lost

- "Cortex uses no model and no network" is now true only while no model is configured, which is the default.
- Cortex cannot see where the program sends the notes, nor whether its arguments really switch its tools off.
- The exam costs 360 calls, one after another, and is repeated when the model, the program, its arguments or the exam change.
- Asking about two notes takes up to six calls, because one answer alone is not steady enough.
- An answer with anything around it, such as a code fence, is thrown away although a person would understand it.
- A program that keeps its session outside the declared environment needs a small script of the person around it.

## Not decided here

Which notes are compared, where the proposals are shown and how the yes for real notes is asked.

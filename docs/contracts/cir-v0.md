# Cognitive Inference Runtime contract v0

**Status:** proposed interface; no provider is enabled or certified. The section [Reaching a model](#reaching-a-model) describes what is built (PROPOSED with [SC-022](../specs/SC-022-model-inside.md)); the rest is not.

## Profiles

- `deterministic`: no model inference and no network; required baseline.
- `local-cpu` and `local-accelerated`: optional, separately installed and measured.
- `subscription`: only an official integration whose exact plan, account, purpose and unattended-use terms are verified.
- `api`: explicit provider credential and spending grant required.
- `hybrid`: routing never crosses data-egress or spending boundaries implicitly.

## Contract

An inference request includes `request_id`, `purpose`, `namespace`, data classification, capability, deadline, maximum retries, maximum cost/tokens when measurable, permitted providers, output schema and cancellation policy. Secrets are references to an OS-backed secret store and never appear in requests, receipts or logs.

Provider adapter operations: `discover`, `health`, `invoke`, `cancel`, and optional `usage`. Capabilities are discovered and versioned. Unknown usage remains `UNKNOWN`; the runtime must not fabricate token counts or cost.

## Failure states

`AUTH_REQUIRED`, `ENTITLEMENT_DENIED`, `QUOTA_EXHAUSTED`, `BUDGET_EXCEEDED`, `PROVIDER_UNAVAILABLE`, `POLICY_DENIED`, `INVALID_OUTPUT`, `CANCELLED`, `UNKNOWN_USAGE`.

No automatic retry on authorization/entitlement failures. No paid fallback without a separate budget grant. No subscription sharing, private endpoint scraping, account token extraction or quota evasion.

## Receipt

Persist provider/model/adapter versions, purpose, policy decision, timestamps, status, usage/cost if reported, input/output digests where lawful, and provenance links. Do not persist private chain-of-thought. Receipt creation must not expose source content in logs.

## Required gates

`ZERO_GPU`, `ZERO_LOCAL_MODEL`, `HEADLESS`, `SUBSCRIPTION_ELIGIBILITY`, `PROVIDER_SWAP`, `OFFLINE_DEGRADED`, `QUOTA_EXHAUSTED`, `BUDGET_AND_CANCEL`, `NO_RECURSION`, `DATA_EGRESS`. Each result is `PASS`, `FAIL`, `NOT_TESTED` or `BLOCKED`, with evidence and test conditions. Mocks do not count as real-provider evidence.

## Reaching a model

Implementation: `src/model_client.ts`, `src/model_exam.ts`, `src/model_cli.ts`. Configuration, notice, caps and receipts: [egress-v0](egress-v0.md). Example: [guide](../guides/language-model.md).

`src/model_client.ts` is the only file that reaches a model. Nothing that opens, finds, saves, withdraws or serves by MCP loads it, and it loads nothing that opens the memory. It is given two texts and a question (same idea, or contradiction) and gives back yes, no or a state; or two notes cut into numbered sentences, and gives back only the numbers to [join](tidy-v0.md#joining-two-notes-srctidy_unionts) or a state. It never tries again and never goes from one provider to the other.

**`orden`** runs the program of the configuration, with its arguments as a list and no shell. The question goes on standard input and the reply is read from standard output: the answer alone, or a JSON object with `result` (or `structured_output`), `is_error` and, if given, `stop_reason` and `usage`. It runs in an empty temporary folder, with only these variables: `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `LC_ALL`, `TZ`, `TMPDIR` (that folder) and `CORTEX_MODEL_CALL=1`. Its standard error is not read. When it ends, or the deadline passes, its process group is killed.

- **Cortex cannot know where that program sends the data.** For the way out it counts as leaving the machine.
- With `HOME` the program can also find the instructions and tools of the person. Switching them off is done by its arguments; Cortex cannot check it.
- A model that is being called cannot use Cortex: with `CORTEX_MODEL_CALL` in the environment, every command and the MCP server stop with `INSIDE_MODEL_CALL`. A program that clears the environment of what it starts takes the mark away, and one that writes in the database file directly does not meet it. The server of `local` was not started by Cortex and has no mark.

**`local`** sends a chat completion request to the address, which can only be of this machine. It follows no redirection and uses no proxy. What does not fit in `context_tokens`, with 1024 tokens for the reply, is not sent.

The reply has to be exactly `{"code": …, "answer": "yes" | "no"}`. The code is a new number on the first line of the question: if it does not come back, the beginning may have been cut. Anything else is thrown away whole:

| What happened | State |
|---|---|
| It asks for a sign-in | `AUTH_REQUIRED` |
| It asks for a payment, or does not allow it | `ENTITLEMENT_DENIED` |
| The quota or a limit is used up | `QUOTA_EXHAUSTED` |
| The text does not fit in `context_tokens` | `BUDGET_EXCEEDED` |
| It cannot be started, does not listen, redirects or fails | `PROVIDER_UNAVAILABLE` |
| The model refuses, or the call has no permit | `POLICY_DENIED` |
| Cut, too large, did not fit, without the code or in another format | `INVALID_OUTPUT` |
| Cancelled, or past the deadline | `CANCELLED` |

For `orden` the state of a failure is read from the words of the program, so it may be a neighbouring one; the reply is thrown away in any case. The person gets the state and a fixed sentence, never the words of the model or of the program.

### The exam

A model proposes nothing until it passes the exam that comes with Cortex: 20 invented pairs for "same idea" and 40 for "contradiction", half of them twins that look alike and where the answer is no. Half of the twins for "contradiction" speak of the very subject of their pair and can both be true: seeing that two notes are about the same thing is not enough. Each pair is asked three times in each order; only six times yes is a proposal. A kind is passed with at most 1 bad proposal in 10 and at least half of the cases found, each kind on its own. An exam that stops halfway decides nothing.

The result is kept in `<configuration>.exam.json` and is good only for the same provider, model, program with arguments or address, `context_tokens` and version of the pairs, questions and rules. `cortex modelo examinar` says the calls and the size and waits for a yes; `cortex modelo ver` says what may be proposed.

- Ten cases of "same idea" and twenty of "contradiction" are a sieve, not a measurement of quality.
- A provider can change what is behind a name. Cortex does not see it: examine it again.
- The result is a file of its owner, who can write it.

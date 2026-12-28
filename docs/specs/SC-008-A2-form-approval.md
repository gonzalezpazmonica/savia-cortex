# SC-008 annex A2 — the yes given in the conversation, through an MCP form

**Status:** PROPOSED · **Amends:** [SC-008](SC-008-mcp-proposals.md) (user scenario step 6, decision 2 and criterion 1) · **Keeps:** rule 5 of [SC-014](SC-014-withdrawn-content-seen-again.md), also with `--form` ([how](#a-withdrawn-text-in-the-form)) · **Implementation:** `src/mcp_form.ts`, behind `--form`, off by default · **Guide:** [form-approval](../guides/form-approval.md)

Merging this annex is the operator's decision. It marks no acceptance criterion as met.

## What changes

SC-008 says that no MCP tool, argument, resource or prompt can accept or reject, and that the decision is taken through a local channel outside MCP. The first half stays true. The second changes, only when the server is launched with `--proposals <store> --form`:

1. After `cortex_propose_observe` or `cortex_propose_revoke` stores a proposal, the server asks the **client** to show the person a form (MCP elicitation). The message is the text stored in the proposal, or the text of the record to withdraw, read back with `proposals show`. The assistant does not write it.
2. `guardar` / `retirar` accepts, bound to that proposal id and to the hash of what was shown. `descartar` / `conservar` rejects. Closing, cancelling, declining, a timeout (5 minutes; `CORTEX_FORM_TIMEOUT_MS`), an error or any other answer leave the proposal `PENDING`.
3. The receipt gains `approval: {state, message, record_id?}`. If asking fails, the receipt comes without `approval` and the assistant asks `cortex_proposal_status`. Without `--form`, tools, schemas and answers are those of before; the descriptions are not ([SC-003-A1](SC-003-A1-server-instructions.md)).
4. Without the client capability, or when the form cannot show the text, `approval.message` gives the terminal command.

## Why

Proposing, saving, searching and reading already worked. The only way to say yes was a terminal command with a hash, which in practice means nothing gets saved.

## The form shows only what fits

Measured on Claude Code 2.1.354, with a scripted local model and no real one: a form message of up to 4 screen rows is shown whole; from the fifth row on it keeps three, adds `… (+N more lines)` and offers no key to unfold it. A yes over folded text would be a yes to text nobody read, so:

- the message is the stored text and nothing else; the question and the effect of the answer are the title and description of the one field;
- a text that needs more than 4 rows of 72 columns (about 250 characters) gets **no form**; the tool description asks the assistant to keep one fact per note;
- a record that changed or is already gone gets no form either.

The count assumes a terminal of 80 columns or more. **In a narrower one Claude Code may fold part of the text**; it says so with `… (+N more lines)`, and the person should press Esc.

Not shown in the form, for lack of room: the claimed source, the reason for a withdrawal, the proposal id and the hash. `proposals show` has them.

## A withdrawn text in the form

Rule 5 of SC-014 says that the MCP proposal tools answer a withdrawn text exactly as any other, so that they cannot be used to test guesses. A missing form would give it away, so **a withdrawn text is asked about like any other** (operator's decision, 2026-12-28), also when the check cannot be made:

- `descartar`, closing the form, a timeout or an error answer exactly as for a new text;
- `guardar` is refused by `proposals accept`, which needs a flag this server never passes. The proposal stays `PENDING` and the reply is the one of a form that decided nothing. Only `proposals show`, in the person's terminal, says why; the server does not log the refusal either.

A new text that gets a yes is saved, so a person who says yes and sees the note stay pending can tell the assistant; the assistant alone cannot tell that reply from a form closed without a choice. Response times are not equalized.

## How a yes is applied: two designs compared

| | A. The MCP process accepts | B. The MCP process runs `cortex proposals accept` (chosen) |
|---|---|---|
| Write handle on the main database in the MCP process | Yes, while accepting | No |
| Code | Acceptance, watermark, warnings and error handling repeated outside `proposals_cli.ts`, or that file refactored | One call per verb to the command that exists |
| Checks at acceptance | The same store function; the command's own steps have to be copied | Those of the command, by construction |
| Cost | No extra process | A Node process per `show`, and per decision |

A third one, recording the yes in the proposal store for a later command to apply, needs a new state and leaves the note unsaved after the person said yes.

**What B gives the MCP process, said plainly.** Its database handle is still read-only, but it can now start a command that writes. The limits are in its code, not in the operating system: it does so only with `--form`, for a proposal of the launch principal and namespace that it has just shown, with the hash of what was shown, and after the client answered the form. It never passes `--despite-withdrawal` or `--skip-withdrawal-check`.

## What this does not protect

**The server cannot tell a person from a client that answers for them.** A yes is whatever the client sends back. A modified or hostile client, or a client set to answer forms by itself, approves anything. Claude Code has such a setting: an `Elicitation` hook can answer a form with no dialog. An assistant that can write files or run commands as the operator can install that hook, or simply run `proposals accept` (the limit already stated in decision 2). The form protects against an assistant that only has the Cortex tools, used through an honest client, and against saving something by accident.

Also:

- The terminal command in `approval.message` carries local file paths (also the state directory, when `CORTEX_STATE_DIR` is set), which the assistant, and so its model provider, gets to read.
- An assistant can ask again about a pending proposal by repeating the call, and can make many proposals. There is one open form per proposal, and no other limit than the pending quota.
- In a session without a dialog (`claude -p`, 2.1.354, tried with the scripted model) no form is answered and the proposal stays pending.

## What is lost

- "No yes ever comes through the MCP connection" stops being true with `--form`.
- Long notes are still approved in the terminal.

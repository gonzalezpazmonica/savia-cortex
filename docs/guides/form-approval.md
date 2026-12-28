# Say yes inside the conversation

With `--form`, when the assistant proposes a memory, Cortex asks you right there whether to save it. Without it, you approve in the terminal, as in [the local guide](local-claude-code.md). The rules are in [SC-008 annex A2](../specs/SC-008-A2-form-approval.md), still a proposal.

## Try it with invented data

```sh
bash scripts/demo_form.sh
```

It creates a new folder under `$TMPDIR` and opens Claude Code there with only this Cortex server, named on the command line; the assistant gets no shell and cannot edit files. It uses your model, like any session. The script writes no setting of yours; Claude Code itself remembers that you trusted the new folder. `--prepare` creates the data and prints the command without opening anything.

## Turn it on

Add `--form` at the end of the server arguments, after `--proposals <store>`, for example in the `mcp.json` that `scripts/install_local.sh --proposals` writes. It needs a client that can show MCP forms (Claude Code 2.1.354 does).

## In the form

The message is exactly what will be remembered, or what will be withdrawn.

| Key | Effect |
|---|---|
| Right arrow | opens the two options |
| Arrows, then Space | picks `guardar` / `descartar`, or `retirar` / `conservar` |
| Down to `Accept`, Enter | sends your choice |
| Esc, or `Decline` | nothing changes; the proposal stays pending |

`Accept` with nothing picked does nothing. To see the form again, ask the assistant to propose the same thing again. Withdrawing cannot be undone, and the answer gives a code to keep for restoring a copy: ask the assistant for it, or note it down.

## When there is no form

The assistant gets a terminal command to give you instead. This happens when the note does not fit in four lines (about 250 characters) or the client cannot show forms. A text that was withdrawn before is asked about like any other, but your yes in the form does not save it: it stays pending, the assistant is not told why, and `proposals show` in your terminal tells you. If your terminal is narrower than 80 columns and you see `… (+N more lines)`, press Esc and use the terminal command.

## The limit

Cortex believes what your client answers. A client or an `Elicitation` hook can answer for you, and an assistant with a shell can approve without any form. Do not treat this as protection against software that runs as you.

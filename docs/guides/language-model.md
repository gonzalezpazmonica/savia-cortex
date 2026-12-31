# Connect a language model (optional)

Cortex works without a model. With one, it can propose that two notes say the same or contradict each other. **It only proposes: nothing changes without your answer.**

Before you start:

- With `orden`, the notes you allow go to that program, and Cortex cannot see where it sends them. Assume that they leave your computer.
- No project is allowed until you name it. The exam sends no note: only invented pairs that come with Cortex.
- Cortex never asks for a key. The program uses the session it already has.

## Example: Claude Code without its interface

You need Claude Code installed and signed in. Write a file that only you can read, for example `~/cortex-model.json`:

```json
{
  "provider": "orden",
  "model": "NAME-OF-THE-MODEL",
  "command": "/absolute/path/to/claude",
  "args": ["-p", "--output-format", "json", "--model", "{model}", "--tools", "", "--strict-mcp-config", "--safe-mode",
    "--disable-slash-commands", "--no-session-persistence"],
  "allowed_projects": [],
  "max_calls_per_pass": 360,
  "max_calls_per_month": 1000,
  "max_tokens_per_pass": 100000,
  "max_tokens_per_month": 5000000
}
```

`command -v claude` gives the path. For the model, use a name that `claude --model` accepts; the full name, not an alias, so that an update does not change it behind the exam.

| Argument | What it does |
|---|---|
| `-p` | One answer and exit. The question goes on standard input |
| `--output-format json` | The answer with its use and whether it failed |
| `--tools ""` | No built-in tools |
| `--strict-mcp-config` | None of your MCP servers |
| `--safe-mode` | None of your instructions, skills, plugins or hooks. The sign-in still works |
| `--disable-slash-commands` | No skills or commands |
| `--no-session-persistence` | The conversation is not saved, so it cannot be resumed. Claude Code may still save some session files |

Do not use `--bare`: it does not use the sign-in of a subscription. Check the arguments against the [official reference](https://code.claude.com/docs/en/cli-reference) of your version; this list was checked with 2.1.358, without running the exam against a real model.

Cortex asks once and never repeats a call. The program may try again on its own when its service fails; what stops it is `deadline_seconds` (120 by default).

Cortex passes only a few variables to the program. If your session depends on another one, such as `CLAUDE_CONFIG_DIR`, point `command` to a script of yours that sets it.

## Example: a server on your computer

```json
{
  "provider": "local",
  "model": "NAME-IN-THE-SERVER",
  "endpoint": "http://127.0.0.1:8080/v1/chat/completions",
  "context_tokens": 8192,
  "allowed_projects": [],
  "max_calls_per_pass": 360,
  "max_calls_per_month": 1000,
  "max_tokens_per_pass": 100000,
  "max_tokens_per_month": 5000000
}
```

`context_tokens` is the size the server was really started with. Some servers cut a longer text without saying so.

## Examine it

```sh
chmod 600 ~/cortex-model.json
export CORTEX_MODEL_CONFIG=~/cortex-model.json
npm run --silent cortex -- modelo examinar
npm run --silent cortex -- modelo ver
```

The first command says how many calls it will make and of what size, and waits for you to write `sí`. With a subscription, that uses quota. Press Ctrl-C to stop it. The second says what the model may propose: "misma idea", "contradicción", both or nothing. If you change the model, the program or its arguments, examine it again.

## Look for what the rules do not see

```sh
npm run --silent cortex -- ordenar buscar scope.json cortex.db proposals.db --con-modelo
```

It shows the notes that would leave, where to and at most how much, and sends nothing. To say yes, repeat it adding `--huella` and the fingerprint it gives. To take a note out, `--without` and its identifier. The proposals wait in the tray: `ordenar lista`.

What each part does and what it does not cover: [inference contract](../contracts/cir-v0.md#reaching-a-model) and [way out](../contracts/egress-v0.md).

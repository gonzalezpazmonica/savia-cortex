# What you asked and Cortex did not know

When `find`, `search` or the context packet find nothing relevant, Cortex notes the question on this machine. The list
shows the ones asked most: what is worth teaching it next ([SC-033](../specs/SC-033-unanswered-questions.md),
proposed).

Say you ask three times for the opening hours of a workshop and there is no note. The list puts it first. Once a note
answers it with its words, it is gone from the list; if you withdraw that note, it comes back.

```sh
cortex preguntas <scope.json> <database>                 # the list; --json for programs
cortex preguntas <scope.json> <database> borrar <id>     # delete one, for good
cortex preguntas <scope.json> <database> borrar --todas  # delete all of them, for good
cortex preguntas apagar                                  # note nothing more (encender to go back)
```

`cortex` stands for `npm run --silent cortex --`, and `--default` replaces the two paths.

## Teach it the answer

You write the answer; Cortex writes none. It becomes a proposal that waits for your yes, like any other:

```sh
echo '{"text":"The workshop opens from nine to two."}' |
  cortex preguntas <scope.json> <database> proponer <id> <proposal-store>
cortex proposals list <scope.json> <database> <proposal-store>
```

The question leaves the list when an accepted note uses enough of its words for `find` to give it.

## For an assistant

The tool `cortex_questions` gives the same list. It is off unless the server is launched with `--questions`, added to
the arguments of the server in your MCP configuration; the installer does not add it. With it, your questions reach the
model of that assistant. Without it, no tool gives them.

## What stays out

- What looks like a password or a key is not noted, also when it is split over lines.
- If `questions.sqlite` is damaged, the command says so and `borrar --todas` removes the file.
- A question that holds the whole text of something you withdrew, in its words or as the kind or the project it was
  asked about, is not written, or not listed if it was asked before.
  Cortex does not keep what you withdraw, so it cannot tell a single word or half a sentence of it: delete that
  question yourself.
- The questions are in `questions.sqlite` in the state directory, not in the database: exports, the daily copy and the
  join of two databases carry none of them. If you back up your whole home folder, that backup has them.
- At most 200 questions or 64 KiB; past that, the least asked and oldest go, and the list says so.

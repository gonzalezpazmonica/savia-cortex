# SC-033: what was asked and not known

**Status:** PROPOSED

## What changes

`find`, `search` and the context packet, in the terminal and over MCP, note the question they answered with nothing
relevant. `cortex preguntas` and the tool `cortex_questions` list them, most repeated first.

- Questions that differ only in capitals, accents, spaces, punctuation or word order are one. No model is used.
- They are kept in `questions.sqlite`, in the state directory, per database and namespace. Not in the database: its
  schema does not change, and no export, copy or join carries them.
- Nothing says "answered": the list searches again each time it is read. A note that answers takes the question out;
  its withdrawal or correction brings it back. A question whose words, kind or project hold a withdrawn text is not written; one noted before
  the withdrawal is never listed, and `cortex preguntas` deletes it, also with the switch off; until that
  command is run it stays in the file.
- A damaged file is named by the error, and `borrar --todas` removes it.
- Not noted: what looks like a password or a key, and anything while the switch is off.
- Caps: 200 questions and 64 KiB per memory; the least asked and oldest go first, and the list says how many went.
- A read makes at most one write more, and answers the same when that write fails.
- `proponer` opens an ordinary proposal with the text the person writes. Cortex writes no answer.
- `cortex_questions` exists only in a server launched with `--questions`.

## Why

A question without an answer was lost. The repeated ones say what is worth writing down next.

## What is lost

A read is no longer free of writes: what a person asked stays in a file of their machine until they delete it, and
whoever can read their state directory can read it. A backup of the whole machine may include it. With `--questions`,
the assistant reads the questions, so they reach the model behind it. A join of two databases does not join their
lists. Until now no file of the state directory held a word of a withdrawn note; a word, or part of a sentence, that
the person asks for after withdrawing it is now in this one, because a whole withdrawn text is all Cortex can
recognise. Deleting the question removes it. Listing searches once per noted question.

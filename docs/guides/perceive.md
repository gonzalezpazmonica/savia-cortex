# Propose memories from a text of work

Give Cortex a text file — a conversation, minutes, a work log — and it proposes a few sentences worth remembering. It needs [a language model](language-model.md) that passed the exam (the `same` part) and a project that you allow in `allowed_projects`. Without them it says what is missing and does nothing.

```sh
cortex perceive acta.txt scope.json cortex.sqlite proposals.sqlite --project Taller
```

The first run sends nothing. It shows the sentences that would leave, where to, and a fingerprint. To say yes, run it again adding `--huella <fingerprint>`. The yes is good only for what was shown: if the file or the configuration changes, ask again.

From forty lines of minutes you might get three proposals: «El proveedor entrega los martes.», «La llave del almacén la tiene Ría.» and «Se decidió no abrir los domingos.»

## What leaves your computer

The text of the file, cut into sentences, to the model of your configuration. Each call leaves a receipt (`cortex salida recibos`) that holds no text. These stay in:

- A sentence that looks like a password or a key, and every line of a private key. The filter looks for known shapes and labels such as `password:`; it does not recognise every secret, so read the notice.
- A sentence with a text that you withdrew.

## Nothing is saved without a yes

Proposals wait with the others: `cortex proposals list`, `show`, `accept` and `reject`, with their usual expiry. Until you accept one, `search`, `find` and `list` do not see it. A no is remembered for that file name. A sentence that you already keep, or that already waits (also as the new text of a correction), is not proposed again.

Five at most for each file; `--max` raises that to 20. They are the first ones in the order of the text. What still waits from a file of the same name counts towards that number.

A file that had its pass is not sent or read again while it stays as it is, even with a larger `--max`: ask for the number you want the first time. A pass that stopped, or had an answer of no use, may be made again, and so may one whose proposals all ran out unanswered.

## Why it copies and does not write

Every proposal is a sentence of your file, letter by letter. A sentence that the model invents, changes or puts together from two is dropped and only counted. So you always know where the words come from, and a withdrawn text cannot come back reworded.

## Limits

- The file is UTF-8 and 65536 bytes at most.
- If your file repeats one sentence of a note of several sentences withdrawn before the pass, it is proposed like any other: only the whole text of what you withdrew is recognised. Say no to it.
- When you withdraw a note, the proposals that wait and say a sentence of it, or the whole of it, end without their text: you cannot accept them.
- When the file holds something that you withdrew, looking for it takes a while (it can be many seconds), both for the notice and after the yes.
- Where the end of a sentence is doubtful (for instance after a short name followed by more text in the same line), the line stays whole. Text written one statement per line gives the best proposals.

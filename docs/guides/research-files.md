# Keeping the file of an inquiry

A worked example with invented data: a bakery whose rye bread does not rise. The commands and their rules are in the [contract](../contracts/research-files-v0.md).

`scope.json` and `cortex.db` are your scope file and database. Each note is saved with `cortex observe`, which prints its `record_id`.

```json
{"source_ref": "notebook:2027-01-12", "observed_at": "2027-01-12T08:00:00Z",
 "text": "why does the rye bread not rise?", "idempotency_key": "rye-question"}
```

Open the file with that identifier. If there are files with similar words, they are listed, with whether they ended refuted.

```sh
echo '{"question_record_id": "<id>", "idempotency_key": "rye-open"}' | npm run cortex -- research open scope.json cortex.db
```

Add a hypothesis with what supports it, then what you plan to do, what came out, and what it rules out. Each is one `research link`:

```json
{"research_id": "<research>", "role": "hypothesis", "statement": "the new flour is weaker",
 "support": [{"record_id": "<note>", "group": "miller"}], "idempotency_key": "rye-h1"}
{"research_id": "<research>", "role": "test", "record_id": "<note>", "about": "<claim>", "idempotency_key": "rye-t1"}
{"research_id": "<research>", "role": "result", "record_id": "<note>", "about": "<claim>", "says": "against",
 "test": "<test note>", "idempotency_key": "rye-r1"}
{"research_id": "<research>", "role": "refutation", "record_id": "<note>", "about": "<claim>", "idempotency_key": "rye-x1"}
```

What is still to be done is added with `cortex agenda add` and linked with `"role": "pending"` and its `agenda_id`.

To go on later, or in a new session:

```sh
npm run cortex -- research list scope.json cortex.db
npm run cortex -- research show scope.json cortex.db <research>
```

`show` says what is asked, how each hypothesis stands and what supports it, what was tried, what was ruled out and with what, and what is missing. If it does not all fit, it says what was left out; ask for more with `--max-bytes`.

A refuted hypothesis is reopened with `cortex research reopen`, naming a note saved after the refutation that comes from somewhere else. Repeating the same test, also if it was saved again as another note, or another copy of the same source, is refused. Name the `test` of each result: without it a repeated test cannot be recognised. The order of the commands does not matter: after a reopening, what would have refused it, such as an earlier run of the same test or an older note from the same source, is refused when linked.

The file records; it does not decide. Nothing in it is a permission to act.

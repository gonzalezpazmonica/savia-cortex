# Use Cortex locally from Claude Code

This guide shows how to run Cortex on your own computer and let Claude Code search it. You do not need to know the project. Every step has a concrete example with made-up data.

> **Status: tried with Claude Code, not accepted as supported.** On 2026-12-23 Claude Code 2.1.354 on Linux x86-64 called the three tools without an interactive screen (`claude -p`), with made-up data. `claude mcp add`, `list`, `get` and `remove` were also run. Not tried: the `/mcp` screen, the approval question for `.mcp.json`, and cloning from GitHub (a local copy was used). The [compatibility record](../specs/SC-003-mcp-stdio.md#compatibility-record) still lists Claude Code as `NOT_TESTED` until the operator accepts the [draft receipt](../contracts/receipts/EC-04-acceptance-draft.md).

## What you get

Cortex is a small local store for notes, called *observations*. Each observation has a text, a source and a date. You add, withdraw and back up observations with a command-line tool. Claude Code can then search them through the Model Context Protocol (MCP), a standard way for an assistant to call local tools.

The connection is read-only. Claude Code can check that Cortex is ready, search it and read one record by its id. It cannot add or change anything. You make every change yourself with the command-line tool.

Cortex keeps its data on your computer. Cortex makes no network calls and uses no AI model unless you configure one ([language model](language-model.md)). Claude Code does use a model: what Claude Code reads with these tools, including the text of a note, is sent to the model provider. Use only made-up data while you try it: this is a preview.

## 1. Check the requirements

You need:

- **Node.js 22.16.0 or later.** The project's `package.json` asks for this. The automated tests use Node.js 22.23.3; this guide was last run with 22.23.2.
- **Git** and **npm**, to get the code and its single dependency.
- **Linux on x86-64.** This is the only tested platform. ARM64 and macOS may work but are not verified. Windows is not covered.
- **Claude Code**, installed and signed in, for steps 6 to 8.

Check your Node.js version:

```sh
node --version
```

Example output:

```text
v22.23.3
```

If the number is lower than 22.16.0, update Node.js first. Releases before 22.16.0 ship a SQLite without FTS5, which Cortex needs. Use an official Node.js build: if the SQLite in your Node.js cannot run FTS5, the command-line tool and the MCP server stop at start with `UNAVAILABLE` and a `detail` line that says so, and they create no database.

Some Linux distributions also build Node.js without TypeScript support. Cortex is written in TypeScript, so with such a build every command stops with `ERR_NO_TYPESCRIPT`, even if the version number is high enough. An official build avoids this.

## 2. Get the code

Clone the repository and install the pinned dependency. `--ignore-scripts` stops npm from running install scripts from packages.

```sh
git clone https://github.com/gonzalezpazmonica/savia-cortex.git ~/savia-cortex
cd ~/savia-cortex
npm ci --ignore-scripts
```

Run every `npm run cortex` command in this guide from `~/savia-cortex`.

## 3. Create your Cortex home

A Cortex *home* is a folder with three things:

- `scope.json` says who you are (the *principal*) and which collection you work in (the *namespace*). Cortex only shows records from that namespace. It may also have an optional `expires_at` (UTC with `Z`, for example `"2027-01-31T00:00:00Z"`). From that moment Cortex refuses every tool call and every command with `IDENTITY_EXPIRED`. Claude Code can still list the tools. Without the field the scope never expires. Any other key in `scope.json` is `INVALID_INPUT`, so a misspelled `expires_at` cannot silently disable expiry.
- `cortex.sqlite` is the database.
- `mcp.json` describes how to start the MCP server for Claude Code.

This guide uses `~/cortex-demo` as the home, `demo-operator` as the principal and `demo` as the namespace.

Create the folder and the scope file. The database appears the first time you add an observation in step 4.

```sh
mkdir -p ~/cortex-demo && chmod 700 ~/cortex-demo
printf '%s\n' '{"principal":"demo-operator","namespace":"demo"}' > ~/cortex-demo/scope.json
cat ~/cortex-demo/scope.json
```

Output:

```text
{"principal":"demo-operator","namespace":"demo"}
```

You write the Claude Code settings yourself in step 6. There is also a script, `bash scripts/install_local.sh --home DIR --principal P --namespace N`, that creates the home, an empty database and an `mcp.json` in one go (it names the server `savia-cortex`). This guide does the steps by hand.

### One memory for all your programs

Programs with a folder each do not find what the others save. Cortex has one default place: `CORTEX_HOME`, else `savia-cortex` in the XDG data directory ([location contract](../contracts/location-v1.md), a proposal not yet approved). The first command below creates it, or connects to the one there is; `where` says where each file is; from then on `--default` takes the place of the two paths:

```sh
cd ~/savia-cortex
bash scripts/install_local.sh --principal demo-operator --namespace demo
npm run --silent cortex -- where
printf '%s\n' '{"query":"greenhouse","limit":10}' | npm run --silent cortex -- search --default
```

In step 6 the server command is then `node --experimental-strip-types "$HOME/savia-cortex/src/mcp.ts" --default` (add `--proposals`, with no path, to let it propose). A program to be told apart in the notes keeps its own scope file (same namespace, another principal) and names the database that `where` prints.

**The default memory does not separate confidentiality levels:** every connected consumer can read all of it. Use it only for work data. What must not be mixed goes in another database with explicit paths.

## 4. Add a made-up observation

The command-line tool reads one JSON object from standard input and prints one JSON object. The fields are:

- `source_ref`: where the note came from. Any label works, for example `fixture:weather-note`.
- `observed_at`: when the fact was true, in UTC, like `2026-11-28T12:00:00Z`.
- `text`: the note itself.
- `idempotency_key`: a name for this request. If you send the same request with the same key again, Cortex returns the first answer instead of adding a copy.

```sh
printf '%s\n' '{"source_ref":"fixture:weather-note","observed_at":"2026-11-28T12:00:00Z","text":"The demo greenhouse stays above 12 degrees at night.","idempotency_key":"demo-observe-1"}' |
  npm run --silent cortex -- observe ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite |
  tee ~/cortex-demo/observe.json
```

Example output (your identifiers will differ):

```text
{"record_id":"a9338c92-eea8-40d4-8d58-43feb3adfd27","version":1,"receipt":"17d35b2f-43cf-44dd-80bc-21124b6aa8dd"}
```

`tee` also saves the answer in `observe.json`. You need the `record_id` in step 9.

## 5. Search from the command line

Send a query and a maximum number of results (`limit`, from 1 to 50):

```sh
printf '%s\n' '{"query":"greenhouse","limit":10}' |
  npm run --silent cortex -- search ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

Output:

```text
{"hits":[{"record_id":"a9338c92-eea8-40d4-8d58-43feb3adfd27","version":1,"source_ref":"fixture:weather-note","observed_at":"2026-11-28T12:00:00.000Z"}],"truncated":false}
```

Things to know about search:

- It finds records whose text contains the query. `GREENHOUSE` finds the same record. Upper and lower case only match for plain English letters (A to Z).
- It is literal: the query is one string, so its words must appear together and in that order. No hits does not mean that it is not stored. For words or a question, use `find`. The descriptions of `cortex_search` and `cortex_find` tell Claude Code this.
- A hit lists the record, its version, its source and its date. It does not include the text.
- Newest records come first. Results are not ranked by how well they match.
- `truncated` is `true` when more records matched than `limit`.

### Ask with your own words: `find`

`find` takes the same input and accepts a question in Spanish or English. It drops common words, ignores accents, matches the start of longer words and orders the records by relevance:

```sh
printf '%s\n' '{"query":"when is the greenhouse watered?","limit":5}' |
  npm run --silent cortex -- find ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

`outcome` is `matches`, `nothing_relevant` or `no_searchable_terms`. Each hit says which of your words it holds (`matched_terms`) and where. A match is a record worth reading, not an answer. There are no synonyms, translation or typo correction. Use `search` to look up an exact string.

**PROVISIONAL, not accepted.** `search` is still the default of the command line; the assistant is told to ask `cortex_find` first ([SC-009-A1](../specs/SC-009-A1-find-first.md), not yet approved). Use `find` knowing what was measured. It [failed its acceptance exam](../research/sc009-exam.md) on 2026-12-24. The [last measurement](../research/sc009-after-exam.md), on questions already used to work on it (so not an acceptance, and a new set should be expected to score lower):

- An accepted document was among the first five for 28 of 45 questions with an answer (62 %, threshold 70 %).
- 4 of 12 questions with no answer got no hits (33 %, threshold 60 %); the other 8 still got `matches`.
- In Spanish alone, an accepted document was among the first five for 17 of 32 (53 %, threshold 60 %).

Do not rely on it to find something, or to tell you there is nothing.

**With an assistant, do not expect better search than over plain files.** In a [measurement of 2026-12-24](../../research/prototypes/busqueda-asistida/RESULTADOS.md) (100 questions on public technical documents, one model, one run), an assistant searching through Cortex answered 67 of 75 and the same assistant searching the documents as files 69 of 75. It has not been shown that Cortex adds anything to search. Through Cortex it also used more calls (median 8 against 3). The measurement used a [proposed description](../specs/SC-016-assisted-search.md) of `cortex_find`, not the one published today.

What Cortex does and a folder of files does not do by itself: what the assistant proposes enters only with your yes, each record says where it came from, and a record you withdraw is no longer returned. Restoring an older copy does not bring it back; saving the same text again stops until you name the withdrawn record, and a reworded text is not recognised. The measurement did not test this, so it says nothing about whether that serves you better.

## 6. Connect Claude Code

Claude Code starts the Cortex MCP server itself, as a local process. It needs the full command with absolute paths to three files: `src/mcp.ts`, `scope.json` and `cortex.sqlite`.

The database must already exist. Finish step 4 first.

The commands below follow the public Claude Code documentation on MCP: <https://code.claude.com/docs/en/mcp>. Check that page if an option has changed.

Run these commands from the project folder where you use Claude Code, for example `~/my-project`. That is not the Cortex folder.

### Way 1: `claude mcp add`

The `--` separates Claude Code's own options from the command that starts the server. Everything after `--` goes to the server unchanged.

For yourself only, in this project (the default *local* scope):

```sh
cd ~/my-project
claude mcp add --transport stdio --scope local cortex -- \
  node --experimental-strip-types "$HOME/savia-cortex/src/mcp.ts" \
  "$HOME/cortex-demo/scope.json" "$HOME/cortex-demo/cortex.sqlite"
```

Your shell turns `$HOME` into your real home folder before Claude Code saves the command. Local scope keeps the setting in your own Claude Code configuration, not in the project.

To share the setting with the project instead, use `--scope project`. Claude Code then writes it to a `.mcp.json` file at the project root:

```sh
claude mcp add --transport stdio --scope project cortex -- \
  node --experimental-strip-types "$HOME/savia-cortex/src/mcp.ts" \
  "$HOME/cortex-demo/scope.json" "$HOME/cortex-demo/cortex.sqlite"
```

The saved paths point into your home folder. Other people will not have the same paths, so prefer local scope for a personal trial.

Check what Claude Code saved:

```sh
claude mcp list
claude mcp get cortex
```

### Way 2: write `.mcp.json` yourself

Create `.mcp.json` at the root of your project:

```json
{
  "mcpServers": {
    "cortex": {
      "command": "node",
      "args": [
        "--experimental-strip-types",
        "${HOME}/savia-cortex/src/mcp.ts",
        "${HOME}/cortex-demo/scope.json",
        "${HOME}/cortex-demo/cortex.sqlite"
      ]
    }
  }
}
```

Claude Code replaces `${HOME}` with your home folder when it reads the file. If you used the install script, the `mcp.json` in the home you gave it holds a server entry you can copy into this file.

The first time Claude Code finds a server in `.mcp.json`, it asks you to approve it. Approve `cortex` only if you wrote or checked the entry yourself.

### Remove the connection later

```sh
claude mcp remove cortex
```

For way 2, also delete the `cortex` entry from `.mcp.json`.

## 7. Check the connection in Claude Code

Start Claude Code in your project and type:

```text
/mcp
```

The list should show `cortex` as connected, with eight tools: `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`, `cortex_history`, `cortex_context`, `cortex_explain` and `cortex_usable`. If it shows *failed* or *pending approval*, see [If something fails](#if-something-fails).

You can also ask:

```text
Call the cortex_status tool and show me the result.
```

The expected result is:

```text
{"schema_version":"3","status":"ok","data":{"status":"ready","mode":"reference-read-only","can_propose":false,"records":1,"pending":null,"version":"0.1.0-preview"},"warnings":[]}
```

Every successful answer has this shape; the result itself is in `data` ([schema version](../contracts/mcp-v0.md#schema-version)).

## 8. Ask Claude Code to search

Ask in plain words, and name the tool to make it clear:

```text
Use cortex_search to look for "greenhouse" with a limit of 5. List the source and date of each hit.
```

Claude Code may ask for permission before the first tool call. The `data` of the answer has the shape of step 5, and each hit adds its kind, its project and the first line of its text:

```text
{"schema_version":"4","status":"ok","data":{"hits":[{"record_id":"a9338c92-…","version":1,"source_ref":"fixture:weather-note","observed_at":"2026-11-28T12:00:00.000Z","kind":null,"project":null,"untrusted_first_line":"…"}],"truncated":false},"warnings":[]}
```

A search hit carries only the first line of the text. To read a note, ask for it by its id:

```text
Use cortex_get on the record_id of that hit and show me the text.
```

`data` then holds `record_id`, `version`, `source_ref`, `observed_at`, `recorded_at`, `text`, `withdrawn_at`, `kind`, `project`, and how and by which identity it was saved (`entered_via`, `principal`). An id that does not exist, or that belongs to another namespace, answers `NOT_FOUND`.

Claude Code sees only records in the namespace from `scope.json` and cannot pick another one. The text it reads with `cortex_get` goes into your Claude Code conversation, so it reaches the model provider. This is one more reason to use made-up data only.

## 9. Withdraw the observation and check it is gone

Withdrawing hides a record from search and removes its text from the database. Send the `record_id`, the version you expect (`1`), a reason and a new idempotency key. Go back to the Cortex folder first: step 6 moved you to your project, and there `npm run --silent` fails without printing anything.

```sh
cd ~/savia-cortex
RECORD_ID=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).record_id' ~/cortex-demo/observe.json)
printf '{"record_id":"%s","expected_version":1,"reason":"demo cleanup","idempotency_key":"demo-revoke-1"}\n' "$RECORD_ID" |
  npm run --silent cortex -- revoke ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

Output:

```text
{"record_id":"a9338c92-eea8-40d4-8d58-43feb3adfd27","version":2,"receipt":"01e8c8bd-6fa3-4337-85e1-3bbd1785b3de","watermark":"1:2eb530bedeb74b5b0d05c759e270d7ce440b8017a56c85153e4d35f23c7936b9"}
```

The version is now `2`. Search again:

```sh
printf '%s\n' '{"query":"greenhouse","limit":10}' |
  npm run --silent cortex -- search ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

Output:

```text
{"hits":[],"truncated":false}
```

Repeat the question from step 8 in Claude Code. `cortex_search` should now return no hits, and `cortex_get` on the same id returns `"version":2` with `"text":null`. The server reads the database on every call, so you should not need to restart Claude Code. The note's text may still appear earlier in that conversation: withdrawing does not remove what was already read.

## 10. Export and restore

An export is a single JSON file with every record in the namespace, including withdrawn ones without their text. It carries hashes so a damaged file is rejected. It is a check against accidents, not proof of who made it.

Export to `backup.json`. `umask 077` keeps the file readable by you only:

```sh
(umask 077; printf '{}\n' | npm run --silent cortex -- export ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite > ~/cortex-demo/backup.json)
```

A backup can be older than a withdrawal, so `restore` also needs two things that are not in the backup: the withdrawal ledger of the source (`cortex.sqlite.withdrawn`) and the latest watermark. `revoke` and `export` print the watermark as `watermark`. Keep it apart from the database and the backup.

Restore into a new, empty database with the same scope. First copy the current ledger next to it, then pass the watermark (here it is read from the backup just written; for an older backup, use the latest one you kept):

```sh
cp ~/cortex-demo/cortex.sqlite.withdrawn ~/cortex-demo/restored.sqlite.withdrawn
CORTEX_WITHDRAWAL_WATERMARK=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).watermark' ~/cortex-demo/backup.json) \
  npm run --silent cortex -- restore ~/cortex-demo/scope.json ~/cortex-demo/restored.sqlite < ~/cortex-demo/backup.json
```

Output:

```text
{"restored":1}
```

The withdrawn record stays withdrawn after the restore:

```sh
printf '%s\n' '{"query":"greenhouse","limit":10}' |
  npm run --silent cortex -- search ~/cortex-demo/scope.json ~/cortex-demo/restored.sqlite
```

Output:

```text
{"hits":[],"truncated":false}
```

To let Claude Code use the restored copy, point the last path of the server command at `restored.sqlite` and reconnect from `/mcp`.

## When a withdrawn text comes back

A withdrawal leaves a *mark* of the erased text in the ledger, made with a secret key: the file `withdrawal.key` in `~/.local/state/savia-cortex` (or in `CORTEX_STATE_DIR`). Saving the same text again stops, also with other spacing or capitals:

```text
{"error":"WITHDRAWN_BEFORE","record_ids":["5b0c…"],"detail":"this text was withdrawn before. …"}
```

Nothing was written. To store it anyway, name every record in `record_ids`:

| Command | How to answer |
|---|---|
| `observe`, `batch` | Add `"despite_withdrawal":["5b0c…"]` to the input, or to the item of the batch |
| `proposals accept` | `--despite-withdrawal 5b0c…` (`proposals show` prints the line to copy) |
| `restore` | `--keep <record_id>` for each record the refusal names |
| `recover` | `--despite-withdrawal 5b0c…` (the reply without `--yes` prints it) |

Your answer is recorded in the database. A reworded text is not recognised, and neither is a withdrawal made with an earlier version. An assistant using the MCP tools is told nothing about it.

**A note that was joined with others.** When one note replaces several, at once or one after another, its text may repeat any of them. Withdraw one of those (`expected_version` 2) and the union is undone: the note that joined them is withdrawn too, with whatever replaced it later, and the others are in force again as they were. `proposals show` says it before your yes, and any command that does it warns `UNION_UNDONE`: `record_ids` are back and `withdrawn_ids` went with it. `revoke` and `batch` say it only afterwards, so propose the withdrawal if you want to look first. One that repeats the whole withdrawn text goes with it; one that only shares a sentence comes back, and the view tells you. Withdraw the union itself and all of it goes. If the command is cut half way nothing withdrawn is shown, but the others may stay hidden: send the same command again to finish.

**A note that replaces others** is checked for withdrawn text inside it as well, and stops with the same error. In a batch, that includes what the batch itself withdraws, also the text of a union that it undoes. If the batch joins notes and withdraws an old version of one of them, the union is undone there and then: `state` says `withdrawn`, and the notes are in force again.

**Carry the key with the ledger.** To restore on another machine, copy `withdrawal.key` to its state directory too (`chmod 600`). Keep it apart from the database and the backups: who has both can test guesses of what you withdrew. If it is missing, unreadable or another one, writes and `restore` fail with `UNAVAILABLE` and `WITHDRAWAL_KEY_…`; nothing is lost, and `detail` says what to do. If the other instance has its own key, add the line of the old one to yours. If the key is lost for good, `--skip-withdrawal-check` writes without the check, one command at a time.

**An older copy of the database** put back beside its ledger does not show the records withdrawn since: a command warns `WITHDRAWN_BY_LEDGER` with their ids. Nothing is erased until you `revoke` them.

### A damaged withdrawal ledger

**Do not delete the damaged line if the database may be an older copy** (one put back from before a withdrawal). That copy does not know what was withdrawn since, so deleting the line serves the withdrawn text again, with no warning.

1. Best: replace the file (`<database>.withdrawn`, or the mirror) with a good copy of the current ledger of the source instance.
2. Without a good copy, if the line still shows a whole record id: note the id, delete the line and run `revoke` on that id before any other command.
3. Without a good copy, if the line shows no whole id and the database may be older: keep the line and do not use that database.
4. Only on a database you know to be current: delete the line and run the command again. Opening the database adds back what it knows, without the mark, so that text is not recognised if it is saved again.

## Load many notes, or replace a changed document

`batch` adds and withdraws up to 500 items in one step. Either every item applies or none does, and a search sees the state before or after it, never half of it.

```sh
printf '%s\n' '{"schema_version":1,"observe":[{"source_ref":"fixture:manual","observed_at":"2026-11-28T12:00:00Z","text":"Section one of the demo manual.","idempotency_key":"manual:s1:r1"}]}' |
  npm run --silent cortex -- batch ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

Example output:

```text
{"observe":[{"record_id":"5b0c…","version":1,"receipt":"9e41…","replayed":false,"state":"active"}],"retire":[]}
```

To withdraw in the same step, add a `retire` list whose items take the fields of `revoke`: `{"record_id":"…","expected_version":1,"reason":"replaced","idempotency_key":"manual:s1:r1:retire"}`. To replace a document that changed, send the new and changed sections in `observe` and the replaced and removed ones in `retire`. The answer then has a `watermark`: keep the latest one for `restore`. Cortex does not know which records form a document: keep the `record_id` of each section.

Rules for the program that sends batches:

- `observed_at` is part of what a key stands for. Use the document's revision time, not the time of the run, or sending the same load again returns `CONFLICT`.
- Build each key from document id, section id and the revision where this text entered. A key made from the content alone breaks when a text goes back to an earlier value: it answers with the old, withdrawn record and adds nothing.
- If a load stops half way, send its batches again from the first one, unchanged. Finished batches answer `"replayed":true` with the same receipts and the rest apply. A restored database is not a target for resubmission: backups carry no receipts, so the notes would be added twice.
- `state` says whether the record is `active` or `withdrawn` now.
- A retirement also withdraws the records derived from it, which the answer does not list. If a later batch names one of them and gets `STALE_VERSION`, it is already withdrawn: drop that item and send the batch again.

Limits: 500 items, 8 MiB of input, 64 KiB per text and 1000 records withdrawn by one batch, derived ones included. Split a larger load: only each batch is atomic. While a large batch runs, another `observe` or `revoke` can fail with `UNAVAILABLE`; send it again with the same key. An export still stops at 4,096 records or 8 MiB and counts withdrawn records, so many replacements can make a namespace impossible to export. A failure names the item, never its text: `{"error":"CONFLICT","item":{"list":"observe","index":12}}`, counting from 0. A record with 1000 or more derived records cannot be retired in a batch. See [the spec](../specs/SC-010-batch-load.md#a-record-with-more-derived-records-than-the-limit).

## Let the assistant propose memories (optional)

By default Claude Code can only read. If you add `--proposals` and a file path to the server command of step 6, it can also *propose* to record a note or to withdraw one. A proposal changes nothing: it waits in that file until you decide, and lapses after 7 days.

```sh
claude mcp remove cortex
claude mcp add --transport stdio --scope local cortex -- \
  node --experimental-strip-types "$HOME/savia-cortex/src/mcp.ts" \
  "$HOME/cortex-demo/scope.json" "$HOME/cortex-demo/cortex.sqlite" \
  --proposals "$HOME/cortex-demo/proposals.sqlite"
```

(`bash scripts/install_local.sh ... --proposals` writes the same into `mcp.json`.) Start Claude Code once, so that the file is created, and ask it to propose a note. Then, in your own terminal:

```sh
cd ~/savia-cortex
npm run --silent cortex -- proposals list ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite ~/cortex-demo/proposals.sqlite
```

The list gives the command to see each proposal in full. That view is written for you, in Spanish: what would be remembered, who proposes it, where it says it comes from, what happens if you say yes or no, and the line to copy to decide. Saying yes is `proposals accept <id> --hash <hash>`: the hash ties your answer to the text you saw. Saying no is `proposals reject <id>`. Add `--json` to any of them to get the same data for another program.

**What this does not protect.** No MCP call accepts a proposal. But an assistant that can run commands on your computer as you (Claude Code can, if you let it) can run `proposals accept` itself, or `observe` without proposing anything. Deny it those commands in its permissions while the data is made up, and do not keep anything that matters in Cortex under an assistant with a shell. Each proposal file serves one database. If you move or copy the database, start a new proposal file. A restore into the same database ends everything that was waiting.

## What Cortex does not do yet

- **No writes through Claude Code.** Started as this guide shows, without `--proposals`, the MCP server only reads: `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`, `cortex_history`, `cortex_context`, `cortex_explain` and `cortex_usable`. Claude Code cannot add, withdraw or propose changes. Use the command-line tool.
- **No meaning-based search.** `search` returns matching records newest first, at most 50; `find` ranks by shared words only.
- **Little text in search results.** On the command line hits carry none, and in Claude Code only the first line; `cortex_get` returns the whole text of one.
- **No network service in this setup.** The MCP server and the command-line tool open no port: Claude Code starts Cortex as a local process. The phone page is a separate server, parked and off, with made-up data, that only runs if you start it by hand ([on your own computer](phone-demo.md), or [with encryption and pairing](phone-vpn.md) on one private address). It does not open your memory.
- **Exports have limits.** At most 4,096 records and 8 MiB per export, for the whole namespace. Saving is not stopped by them. Withdrawn records still count. From 80% of either limit, `observe`, a `batch` with observations and `proposals accept` of a new note also write a warning on standard error (`BACKUP_NEAR_LIMIT`, later `BACKUP_OVER_LIMIT`) with `notes_left`, and `printf '{}\n' | npm run --silent cortex -- status <scope.json> <database>` reports the same at any time. `cortex_status` in Claude Code does not report it yet.
- **Preview only.** Use made-up data. Data formats may change between versions.

## If something fails

The command-line tool prints errors as JSON on standard error, for example `{"error":"CONFLICT"}`, and exits with code 1. A wrong number of arguments prints a usage line and exits with code 2.

| You see | What it means | What to do |
|---|---|---|
| `{"error":"UNAVAILABLE","detail":"NO_DEFAULT_MEMORY: ..."}` | `--default` was given and there is no default memory. Nothing was created. | Create it with `install_local.sh` without `--home`, or pass the two paths. |
| `Usage: cortex <observe\|search\|find\|revoke\|export\|restore\|batch\|status> <scope.json> <database>` | An argument is missing. | Pass the operation, the scope file and the database, in that order. |
| `{"error":"INVALID_INPUT"}` | The JSON is broken, a field is missing or empty, the date is not in UTC with `Z`, or `limit` is outside 1 to 50. | Compare your input with the examples above. |
| `{"error":"IDENTITY_EXPIRED"}` | `scope.json` has an `expires_at` that has already passed. Claude Code shows the same word as the tool result. | Set a later `expires_at` in UTC with `Z` (for example `"2027-01-31T00:00:00Z"`), or remove the field to have no expiry. |
| `{"error":"CONFLICT"}` | You reused an idempotency key with different content. | Use a new `idempotency_key` for a new request. |
| `{"error":"UNAUTHORIZED"}` | The input or the export names a namespace other than the one in `scope.json`. | Remove the `namespace` field from your input, or restore with the scope used for the export. |
| `{"error":"NOT_FOUND"}` | No record with that `record_id` in this namespace. | Copy the `record_id` from the `observe` answer. |
| `{"error":"STALE_VERSION"}` | The record's version is not the one you sent. A record that is already withdrawn is at version 2. | Search for the record. If it no longer appears, it is already withdrawn. |
| `{"error":"ALREADY_REVOKED"}` | The record was already withdrawn. | Nothing to do. |
| `{"error":"INVALID_BUNDLE"}` | The export file is damaged, edited or from another namespace. | Export again from the original database. |
| `{"error":"TARGET_NOT_EMPTY"}` | Restore needs an empty database. | Restore to a new file name. |
| `{"error":"UNAVAILABLE","detail":"WITHDRAWAL_..."}` | `restore` is missing the withdrawal ledger or the watermark, or they do not match. Nothing was restored. | Do what `detail` says. Do not use an older watermark. |
| `{"error":"UNAVAILABLE","detail":"WITHDRAWAL_LEDGER_UNREADABLE: ..."}` | The withdrawal ledger or its mirror cannot be read or has a damaged line. `search`, `find`, `get`, saving, `export`, withdrawing and `restore` stop. | See [a damaged withdrawal ledger](#a-damaged-withdrawal-ledger). |
| `{"warning":"WITHDRAWAL_LEDGER_DAMAGED",...}` | A line is damaged, but reads can go on: another whole line says the same, or the line was cut before it named a record, and then an older database may show what it withdrew. | See [a damaged withdrawal ledger](#a-damaged-withdrawal-ledger). |
| `{"error":"WITHDRAWN_BEFORE",...}` | The text was withdrawn before. Nothing was written. | See [when a withdrawn text comes back](#when-a-withdrawn-text-comes-back). |
| `{"error":"UNAVAILABLE","detail":"WITHDRAWAL_KEY_..."}` | The key of the withdrawal marks is missing, unreadable or another one. Nothing was written or lost. | Do what `detail` says. |
| `{"error":"RESTORE_IN_PROGRESS",...}` | A restore of this database is still running. | Retry later, or raise `CORTEX_RESTORE_WAIT_MS`. |
| `{"error":"LIMIT_EXCEEDED"}` | The input is larger than 8 MiB, or a batch has more than 500 items. Nothing was applied. | Split the input. |
| `{"error":"LIMIT_EXCEEDED","detail":"export refused: ..."}` | The export would be larger than 8 MiB or have more than 4,096 records. A refused export loses nothing: the database is unchanged. | Keep your last export and follow `detail`. Do not delete the database. Exports over the limit are not supported yet. |
| `{"error":"LIMIT_EXCEEDED","limit":"withdrawn_records"}` | The batch would withdraw more than 1000 records, derived ones included. Nothing was applied. | Retire fewer records per batch. |
| `{"error":"UNAVAILABLE"}` | Cortex could not open or use the files. | Check the paths, and that the database exists and you can read it. |

In Claude Code:

- **`/mcp` shows `cortex` as failed.** Run the same server command by hand, with no input, and read the error:

  ```sh
  node --experimental-strip-types "$HOME/savia-cortex/src/mcp.ts" "$HOME/cortex-demo/scope.json" "$HOME/cortex-demo/cortex.sqlite" < /dev/null
  ```

  `{"error":"UNAVAILABLE"}` usually means the database does not exist yet or a path is wrong. Add an observation first (step 4) and use absolute paths. `{"error":"INVALID_INPUT"}` means `scope.json` is not valid. A warning that SQLite is an experimental feature is normal, and so is the line `{"event":"SHUTDOWN","store":"closed"}`. If that is all you see and the command ends, the server command works, and the problem is in the Claude Code settings.
- **`/mcp` shows pending approval.** Approve the `.mcp.json` server when Claude Code asks, or restart Claude Code in the project.
- **A tool call fails with invalid arguments (`INVALID_INPUT`).** `cortex_search` accepts only `query` (1 to 1,024 bytes, required), `limit` (1 to 50), `kind` and `project`. `cortex_get` accepts only `record_id` (1 to 128 characters of `A-Z a-z 0-9 . _ : -`).
- **`UNKNOWN_TOOL`.** With the server started as this guide shows, without `--proposals`, only `cortex_status`, `cortex_search`, `cortex_find`, `cortex_get`, `cortex_history`, `cortex_context`, `cortex_explain` and `cortex_usable` exist. Writes go through the command-line tool.
- **`cortex_get` says `NOT_FOUND`.** No record with that id in your namespace. Copy the `record_id` from a search hit.
- **A tool result says `UNAVAILABLE`.** The database could not be read. Check that the file still exists and that no other program has locked it for long.

## Learn more

- [Local reference preview](../plans/reference-preview.md): what the command-line tool and MCP server cover today.
- [MCP contract](../contracts/mcp-v0.md): the intended MCP surface.
- [Contribution guide](../../CONTRIBUTING.md): how to report a result from this guide.

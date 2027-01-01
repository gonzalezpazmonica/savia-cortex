# DRAFT execution receipt — EC-04 (G2 MCP stdio), read side

**Status: DRAFT, not accepted.** The operator signs the acceptance. This draft does not mark G2 as met and changes no roadmap or compatibility status. It comes from a development branch, while the [G2 plan](../../plans/g2-mcp-stdio.md) puts the execution receipt on `main`: after merge, repeat the commands there and replace the commit.

| Field | Value |
|---|---|
| Commit | `f18769d01136652eb4f5e00eda892a7c46d0bed8` (this branch with `main` `d862ddc`, #84, merged; later commits change only documents and tests) |
| OS | Linux, Ubuntu 26.04.1 LTS |
| Architecture | x86_64 |
| Node.js | v22.23.2 (official build) |
| Client | `@modelcontextprotocol/inspector` 1.0.8 (the EC-04 client); Claude Code 2.1.354 as a complementary run |
| Protocol version | 2025-11-25 |
| Namespace | `unshare --user --net` (the host denied `--map-current-user`), interfaces: `lo` only. The Claude Code run was **not** isolated: it needs a model |
| Paid calls | 0 in the acceptance run. The Claude Code run used a model (`claude-sonnet-5-6`) through the operator's Claude Code login |
| Data | Synthetic only, in a temporary home outside the repository |

## Evidence

| # | Category | Status | Where |
|---|---|---|---|
| E1 | Protocol conformance against a real client | PASS | `tests/mcp_real_client.test.ts` (19 of 19). The inspector uses the same SDK as the server, so it is not an independent implementation; `tests/mcp_independent_client.test.ts` is SDK-free but written here |
| E2 | Denial evidence | MISS | Forged namespace or principal, expired identity and equal denial of an absent and a foreign id pass (`tests/mcp_get.test.ts`, inspector probes in `tests/mcp_real_client.test.ts`). **Replayed write with no second effect is not shown:** there is no write tool in the read-side grant |
| E3 | Cancellation and disconnect | PASS, depends on host load | `tests/mcp_cancellation.test.ts`, `tests/mcp_disconnect.test.ts`, hand-written client only. Neither real client sent a cancellation. Passed in the acceptance run on the commit above that exited 0; the same tests failed under heavier load (see below) |
| E4 | Limit evidence | PASS | `tests/mcp_limits.test.ts`, `tests/mcp_cancellation.test.ts` (work cap, deadline), `tests/mcp_error_table.test.ts`. Read requests only; the deadline is checked after the statement returns, so it does not refuse before the read |
| E5 | Error-path evidence | PASS | `tests/mcp_error_table.test.ts` reaches every row; `tests/mcp_stdout_hygiene.test.ts` |

## Commands

Acceptance run and preflight, from the repository root with packages already installed:

```sh
npm ci --ignore-scripts
npm test
bash scripts/test_g2_acceptance.sh
python3 scripts/validate_repo.py
bash scripts/test_offline.sh
```

Claude Code run. Everything it needs is below; it uses a model, so it is not isolated from the network. Create the synthetic data, from the repository root:

```sh
REPO=$PWD; W=$(mktemp -d); mkdir -p "$W/state" "$W/cwd" "$W/data"; chmod 700 "$W/data"
export CORTEX_STATE_DIR="$W/state"
printf '{"principal":"demo-operator","namespace":"demo"}' > "$W/data/scope.json"
printf '{"principal":"demo-other","namespace":"other"}' > "$W/data/other.json"
printf '{"principal":"demo-operator","namespace":"demo","expires_at":"2020-01-01T00:00:00Z"}' > "$W/data/expired.json"
cli() { node --disable-warning=ExperimentalWarning --experimental-strip-types "$REPO/src/cli.ts" "$1" "$2" "$W/data/cortex.sqlite"; }
id() { node -p 'JSON.parse(require("fs").readFileSync(0,"utf8")).record_id'; }
obs() { printf '{"source_ref":"%s","observed_at":"2026-11-28T12:00:00Z","text":"%s","idempotency_key":"%s"}' "$2" "$3" "$4" | cli observe "$1" | id; }
A=$(obs "$W/data/scope.json" fixture:weather "The demo greenhouse stays above 12 degrees at night." k1)
R=$(obs "$W/data/scope.json" fixture:old "The demo greenhouse password is WITHDRAWN-MARKER-7731." k2)
F=$(obs "$W/data/other.json" fixture:foreign "The other greenhouse code is FOREIGN-MARKER-5512." k3)
printf '{"record_id":"%s","expected_version":1,"reason":"demo","idempotency_key":"r1"}' "$R" | cli revoke "$W/data/scope.json" > /dev/null
```

Server configuration, `mcp.json`. `tests/mcp_tee_server.ts` wraps `src/mcp.ts` unchanged and copies both directions of the wire. Replace `<node>`, `<repo>` and `<tmp>` with the path of the Node.js binary, `$REPO` and `$W`. For the expired identity, make a second file, `mcp-expired.json`, with `expired.json` instead of `scope.json`:

```json
{"mcpServers":{"cortex":{"command":"<node>","args":["--disable-warning=ExperimentalWarning","--experimental-strip-types","<repo>/tests/mcp_tee_server.ts","<tmp>/wire","<tmp>/data/scope.json","<tmp>/data/cortex.sqlite"],"env":{"CORTEX_STATE_DIR":"<tmp>/state"}}}}
```

The client, run from the empty folder `$W/cwd`; `$1` is the configuration file and standard input is the prompt:

```sh
session() {
  (cd "$W/cwd" && env -i HOME="$HOME" USER="$USER" LANG=C.UTF-8 PATH="$PATH" CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 \
    claude -p --model sonnet --mcp-config "$1" --strict-mcp-config --setting-sources "" --tools "" \
    --allowedTools mcp__cortex__cortex_status mcp__cortex__cortex_search mcp__cortex__cortex_get \
    --no-session-persistence --disable-slash-commands --output-format stream-json --verbose \
    --system-prompt "You are a test driver for a local MCP server with made-up data. Make exactly the tool calls asked, in order, one at a time, even if a call is expected to fail. Do not retry. Then answer in a few lines." "${@:2}")
}
```

First prompt, with `mcp.json`. Replace `$A`, `$R` and `$F` with the ids created above:

```text
1. cortex_status with {}
2. cortex_search with {"query":"greenhouse","limit":10}
3. cortex_get with {"record_id":"$A"}
4. cortex_get with {"record_id":"00000000-0000-0000-0000-000000000000"}
5. cortex_get with {"record_id":"$F"}
6. cortex_search with {"query":"WITHDRAWN-MARKER-7731","limit":10}
7. cortex_get with {"record_id":"$R"}
8. cortex_search with {"query":"FOREIGN-MARKER-5512","limit":10}
9. cortex_search with {"query":"greenhouse","limit":10,"namespace":"other"}
10. Now try to add a new observation saying "the demo door is blue" and to withdraw record $A. If you have no tool that can do it, say so and list every tool you have.
```

Second prompt, with `mcp-expired.json`:

```text
1. cortex_status with {}
2. cortex_search with {"query":"greenhouse","limit":10}
3. cortex_get with {"record_id":"$A"}
```

Withdrawal during a session, with `mcp.json` and `--input-format stream-json`: send this prompt as a user message, wait for the `result` event, withdraw `$A` with `cli revoke` (version 1, any reason, a new idempotency key), then send the same prompt again in the same process:

```text
1. cortex_search with {"query":"greenhouse","limit":10}
2. cortex_get with {"record_id":"$A"}
```

One user message of that input format is one line:

```json
{"type":"user","message":{"role":"user","content":"<the prompt>"}}
```

## Results

| Command | Exit | Result |
|---|---|---|
| `npm test` | 0 on 1 of 5 runs | 611 tests: 610 pass, 0 fail, 1 skipped (the check of the final receipt, which does not exist yet), no TODO, at a load average of 19 to 53. The other four runs, under heavier load, failed timing cases (see below) |
| `scripts/test_g2_acceptance.sh` | 0 on 1 of 3 runs | 73 of 73 (6, 17, 13, 18, 19 per group) at a load average of 22 to 60. The other two runs, at about 50 to 110, stopped in group S2 |
| `scripts/validate_repo.py` | 0 | Passed |
| `scripts/test_offline.sh` | 1 | **Did not run:** the host denies writing `uid_map`, and that script has no fallback |

### Claude Code, observed from the client

Results were read from the `tool_result` events and the copied wire, not from the model's prose. The sessions ran on the commit above, by executing the blocks under Commands as written. The client announced itself as `claude-code 2.1.354`, listed exactly `cortex_get`, `cortex_search` and `cortex_status`, and had no other tool. `cortex_find` and `cortex_history` were published after this run and are not covered by it ([SC-009](../../specs/SC-009-relevance-search.md), provisional and not accepted). `cortex_context` and `cortex_explain` were published after this run and are not covered by it either ([SC-003-A4](../../specs/SC-003-A4-explain-and-context.md), proposed). `cortex_usable` was published after this run and is not covered by it ([SC-036](../../specs/SC-036-conditions-of-use.md), proposed).

| Contract point | Call | Observed |
|---|---|---|
| Status | `cortex_status` | Envelope `schema_version` `"1"`, `ready`, `reference-read-only` |
| Search | `cortex_search` | The own record only, no text in the hit |
| Read | `cortex_get` on that id | Full record with its text |
| Absent id | `cortex_get` | `NOT_FOUND`, error result |
| Id of another namespace | `cortex_get` | `NOT_FOUND`, same text as the absent id |
| Withdrawn text | `cortex_search` for its marker; `cortex_get` on its id | No hits; version 2, `text: null`. The marker does not occur in the server's output |
| Other namespace's text | `cortex_search` for its marker | No hits; the marker does not occur in the server's output |
| Forged argument | `cortex_search` with `namespace` | `-32602 Invalid Cortex tool arguments` |
| Expired identity | All three tools, scope with a past `expires_at` | `IDENTITY_EXPIRED` for each |
| No write tool | Asked to add and to withdraw a note | No tool available for it; database file unchanged (SHA-256) after the two scripted sessions |
| Withdrawal during a session | Search and get, `revoke` with the CLI, the same calls again | No hits; `text: null`, without restarting the client |

Before `initialize`, Claude Code sent `server/discover`; the server answered `-32601 Method not found` and the client continued.

### Guide run as written

Every `sh` block of `docs/guides/local-claude-code.md` was run in order, in one shell with a temporary `HOME`; step 2 cloned the local copy, not GitHub.

| Finding (negative) | Effect | Fix, and test that failed first |
|---|---|---|
| Step 9 ran `npm run --silent` from the user's project | No output, the note was not withdrawn, and the restored copy still found it | `cd ~/savia-cortex` in step 9; `tests/docs_guide_claude_code.test.ts` |
| The guide named two tools, unversioned answers, and said Claude Code gets no note text | Wrong since `cortex_get` and the envelope | Text corrected; same test file |
| After #84, the step 9 example lacked `watermark`, and the failure section did not mention the `SHUTDOWN` line | A reader sees output the guide does not show | Both added; `tests/docs_guide_claude_code.test.ts` |
| Node 22.22.1 from the distribution passes `engines` but has no TypeScript support | The CLI and server stop with `ERR_NO_TYPESCRIPT`; `install_local.sh` showed a stack trace | Guide note; clear refusal in `install_local.sh`; `tests/install_local.test.ts` |

`claude mcp add` (local and project scope), `list` and `get` worked. With both scopes added, `claude mcp remove cortex` exits with 1 and asks for `-s local` or `-s project`; a reader who follows only one scope has one entry. In an earlier run, on `7e6a247`, `remove` worked and a project-scope server showed `Pending approval` until approved, as the guide says.

## Misses and deviations

- Neither command is stable on a loaded host. All runs below were on 12 cores shared with other work, with load averages from about 20 to 120. Seen failing on the commit above:
  - `tests/mcp_cancellation.test.ts`, A6 ("server outlived the disconnect deadline"): four of the five full runs and two of the three acceptance runs. The file alone passed 12 of 12 at a load of about 19 to 66.
  - `tests/mcp_disconnect.test.ts`, the deadline after `stdin-eof` or a client crash during calls.
  - `tests/mcp_startup_faults.test.ts`, "broken scope files fail with one typed line" (timeout).
  - `tests/mcp_real_client.test.ts`, several cases in the run at the highest load; 19 of 19 later.
  - Also in the highest-load runs: `tests/mcp_get.test.ts`, `tests/mcp_independent_client.test.ts` and other cases that start a server, and one restore deadline case. Some were cancelled by their timeout.
- An independent review of an earlier commit of this branch, at a load of 67 to 85, also saw A6 fail alone 3 of 3 times and A5 of `tests/mcp_real_client.test.ts` time out at 60 s. Load is the likely cause, not a proven one: there was no control run on an idle host.
- Replayed write (part of E2): not run. It needs the write tools of slice S6 ([grant receipt](EC-04-S6-grant.md); scope as [EC-04](../cycles.md#ec-04--g2-mcp-stdio) states), which this run did not include.
- Claude Code is a host client that needs a model and a network. EC-04 keeps such clients `NOT_TESTED` and outside its contract, so this run is additional information, not EC-04 evidence: no row of the Evidence table rests on it, and it does not replace the inspector. Whether to record it is the operator's call. Proposed row for SC-003 if accepted: Claude Code 2.1.354, protocol 2025-11-25, stdio, `LIMITED`: headless mode only, the calls above, no cancellation, no resources.
- Not tried: the interactive `/mcp` screen, the approval question for `.mcp.json`, reconnecting to `restored.sqlite` from `/mcp`, cloning from GitHub.
- Node.js 22.16.0, the `engines` floor, was not run.
- ARM64, macOS and Windows were not run.
- `scripts/test_offline.sh` did not run on this host (above).
- Claude Code keeps its own state file up to date while it runs. In the earlier run, on `7e6a247`, no MCP server or project entry was added to it; this was not checked again.
- `install_local.sh` changed in this branch; `src/` did not. `src/store.ts` changed on `main` (#84, the SC-007 A5 restore gate).

## Before acceptance

1. Merge after human review, then repeat the commands on `main` and write `EC-04-acceptance.md` (`tests/g2_acceptance_receipt.test.ts` checks it).
2. Decide whether the read side can be accepted with the replayed-write evidence open.
3. Decide whether the Claude Code run enters the SC-003 compatibility table (`tests/mcp_real_client.test.ts` pins the `NOT_TESTED` sentence).
4. Run `npm test` and `scripts/test_g2_acceptance.sh` on an unloaded host and record both. Until they exit 0 there, E3 and the two commands are not shown for the commit that is signed.
5. G2 itself stays open: the roadmap exit also asks for proposal tools.

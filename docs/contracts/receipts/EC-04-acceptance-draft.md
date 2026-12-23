# DRAFT execution receipt — EC-04 (G2 MCP stdio), read side

**Status: DRAFT, not accepted.** The operator signs the acceptance. This draft does not mark G2 as met and changes no roadmap or compatibility status. It comes from a development branch, while the [G2 plan](../../plans/g2-mcp-stdio.md) puts the execution receipt on `main`: after merge, repeat the commands there and replace the commit.

| Field | Value |
|---|---|
| Commit | `32fb3e885a1b8618d8c222c55920bcfe0323b3ac` |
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
| E1 | Protocol conformance against a real client | PASS | `tests/mcp_real_client.test.ts` (19 of 19). The inspector uses the same SDK as the server, so it is not an independent implementation; `tests/mcp_independent_client.test.ts` is SDK-free but written here. Claude Code run below |
| E2 | Denial evidence | MISS | Forged namespace or principal, expired identity and equal denial of an absent and a foreign id pass (`tests/mcp_get.test.ts`, inspector probes, Claude Code run). **Replayed write with no second effect is not shown:** there is no write tool in the read-side grant |
| E3 | Cancellation and disconnect | PASS | `tests/mcp_cancellation.test.ts`, `tests/mcp_disconnect.test.ts`, hand-written client only. Neither real client sent a cancellation |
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

Claude Code run. `mcp.json` starts the server with the temporary scope file and database; `tests/mcp_tee_server.ts` wraps `src/mcp.ts` unchanged and copies both directions of the wire. `CORTEX_STATE_DIR` points at the temporary folder. Run from an empty folder:

```text
claude -p --model sonnet --mcp-config <tmp>/mcp.json --strict-mcp-config \
  --setting-sources "" --tools "" --no-session-persistence --disable-slash-commands \
  --allowedTools mcp__cortex__cortex_status mcp__cortex__cortex_search mcp__cortex__cortex_get \
  --output-format stream-json --verbose --system-prompt "<make exactly the calls asked>" < calls.txt
```

## Results

| Command | Exit | Result |
|---|---|---|
| `npm test` | 0, not on every run (see below) | 589 tests: 579 pass, 0 fail, 1 skipped (the check of the final receipt, which does not exist yet), 9 TODO that fail by design (SC-007 A5 gate, not implemented) |
| `scripts/test_g2_acceptance.sh` | 0 | 73 of 73 (6, 17, 13, 18, 19 per group). Also passed on `7e6a247`, before the changes of this branch |
| `scripts/validate_repo.py` | 0 | Passed |
| `scripts/test_offline.sh` | 1 | **Did not run:** the host denies writing `uid_map`, and that script has no fallback |

### Claude Code, observed from the client

Results were read from the `tool_result` events and the copied wire, not from the model's prose. The sessions ran on `7e6a247`; `src/` is identical in the commit above. The client announced itself as `claude-code 2.1.354`, listed exactly `cortex_get`, `cortex_search` and `cortex_status`, and had no other tool.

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
| No write tool | Asked to add and to withdraw a note | No tool available for it; database bytes unchanged after the two scripted sessions |
| Withdrawal during a session | Search and get, `revoke` with the CLI, the same calls again | No hits; `text: null`, without restarting the client |

The live-withdrawal session used the `.mcp.json` shape of the guide (`node` from `PATH`, `${HOME}` in the paths), passed with `--mcp-config`. Before `initialize`, Claude Code sent `server/discover`; the server answered `-32601 Method not found` and the client continued.

### Guide run as written

`docs/guides/local-claude-code.md` steps 2 to 6, 9, 10 and the failure commands were run with a temporary `HOME`; step 2 cloned the local copy, not GitHub.

| Finding (negative) | Effect | Fix, and test that failed first |
|---|---|---|
| Step 9 ran `npm run --silent` from the user's project | No output, the note was not withdrawn, and the restored copy still found it | `cd ~/savia-cortex` in step 9; `tests/docs_guide_claude_code.test.ts` |
| The guide named two tools, unversioned answers, and said Claude Code gets no note text | Wrong since `cortex_get` and the envelope | Text corrected; same test file |
| Node 22.22.1 from the distribution passes `engines` but has no TypeScript support | The CLI and server stop with `ERR_NO_TYPESCRIPT`; `install_local.sh` showed a stack trace | Guide note; clear refusal in `install_local.sh`; `tests/install_local.test.ts` |

`claude mcp add` (local and project scope), `list`, `get` and `remove` worked. A project-scope server shows `Pending approval` until approved, as the guide says.

## Misses and deviations

- `npm test` is not stable on a loaded host. With a load average of 24 to 60 on 12 cores, 3 of 5 full runs at the commit above passed all but one or two tests: the A6 case of `tests/mcp_cancellation.test.ts` ("server outlived the disconnect deadline") and, once, "broken scope files fail with one typed line" of `tests/mcp_startup_faults.test.ts` (20 s timeout). The base `7e6a247` without this branch failed the same two in 2 of 3 runs. `mcp_cancellation.test.ts` alone passed 6 of 6, and the acceptance script passed every time. The cause was not investigated; the A6 deadline evidence (E3) depends on host load.
- Replayed write (part of E2): not run, needs the write tools (S6, not granted).
- Claude Code is a host client that needs a model and a network. EC-04 keeps such clients `NOT_TESTED` and outside its contract, so this run is complementary evidence and does not replace the inspector. Whether to record it is the operator's call. Proposed row for SC-003 if accepted: Claude Code 2.1.354, protocol 2025-11-25, stdio, `LIMITED`: headless mode only, the calls above, no cancellation, no resources.
- Not tried: the interactive `/mcp` screen, the approval question for `.mcp.json`, reconnecting to `restored.sqlite` from `/mcp`, cloning from GitHub.
- Node.js 22.16.0, the `engines` floor, was not run.
- ARM64, macOS and Windows were not run.
- `scripts/test_offline.sh` did not run on this host (above).
- Claude Code keeps its own state file up to date while it runs. No MCP server or project entry was added to it, and `~/.savia/cortex` was unchanged.
- `install_local.sh` changed in this branch; `src/` did not.

## Before acceptance

1. Merge after human review, then repeat the commands on `main` and write `EC-04-acceptance.md` (`tests/g2_acceptance_receipt.test.ts` checks it).
2. Decide whether the read side can be accepted with the replayed-write evidence open.
3. Decide whether the Claude Code run enters the SC-003 compatibility table (`tests/mcp_real_client.test.ts` pins the `NOT_TESTED` sentence).
4. G2 itself stays open: the roadmap exit also asks for proposal tools.

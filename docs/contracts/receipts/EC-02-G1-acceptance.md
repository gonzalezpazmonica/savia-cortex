# Execution receipt — EC-02 (G1 acceptance run)

Fields follow the "Execution receipt" section of the [cycle contracts](../cycles.md). Values that were not recorded during the cycle are marked "not recorded". They are not estimated. This receipt records what was observed, including misses. It does not decide G1: the decision belongs to the owner.

| Field | Value |
|---|---|
| Cycle ID | EC-02 — G1 deterministic vertical slice, acceptance run. Opened after PR #47 and PR #60; later runs on this branch are listed under Re-run and Final run |
| Spec revision | [SC-006](../../specs/SC-006-deterministic-first-slice.md), approved revision `cd3cfba` (blob `ca23aac1e572b5921c02c3eba682643d19c1086f`), see the [approval receipt](SC-006-approval.md). The run used the file as on main at `879a6fd` |
| Grant reference | not recorded. The 2026-12-02 owner decisions were interactive answers with no immutable link (see the approval receipt). This run was started by the owner's instruction for the acceptance run, also with no link |
| Branch and commit | Branch `agent/test-20261208-cortex-g1-aceptacion`, created from `origin/main` at `879a6fd82e692174f04c4b953b334c3515ab11a5`. The first run (steps 1 to 8) ran against that commit, where this receipt was the only change. The branch later gained script and test changes (see Re-run); the current evidence is the Final run at `5a74c80` |
| Start and end | First run: start 2026-12-08T07:56:18Z, last check 07:58:19Z, receipt written and PR opened 07:59:06Z. Re-run: from 08:40:10Z (end not recorded). Final run: 09:27:58Z to 09:28:43Z |
| Budget consumed | Paid calls: 0. Tasks: not recorded (three runs on this branch; the Re-run is called the fourth task of EC-02). Working time: not recorded in total; the first run took about two minutes of checks plus writing this receipt. Private data: none, synthetic fixtures only |
| Effects observed | Temporary directories under `/tmp` (deleted at the end of the run; see Rollback). `node_modules` in this worktree (not committed). In the first run, one new file on the branch (this receipt) plus a CHANGELOG line; later commits add scripts and tests (see Re-run). Network: see Deviations, items 1 and 2 |
| Rollback status | Not needed. Close the PR to discard this receipt. The temporary install and stores under `/tmp` hold only synthetic data and were removed |

## Environment

| Item | Observed |
|---|---|
| OS | Ubuntu 26.04.1 LTS, kernel Linux 7.0.0-44-generic |
| Architecture | x86_64. Linux ARM64 stays **unverified**: nothing was run on it |
| Node | v22.23.3 (`/usr/local/bin/node`), above the `engines` floor `>=22.16.0` |
| SQLite (bundled in `node:sqlite`) | 3.51.3. FTS5 verified: `CREATE VIRTUAL TABLE ... USING fts5(x)` succeeds, and the installer's own FTS5 check passed |
| Other tools | strace 6.19, util-linux `unshare`. `unshare --user --net` (no uid map) works without sudo. Only the `--map-current-user` variant, which `scripts/offline_check.sh` probes, is denied (step 3, step 8) |
| GPU, model weights, Savia | none present or used. The only runtime dependency is `@modelcontextprotocol/sdk` 1.32.2 |

## Steps, commands and observed results

*History: this section records the first run at `879a6fd`. The final run on one commit is in "Final run" below.*

The install and the scenario ran in a copy of the commit made with `git archive HEAD`, in a temporary directory (`$T`). The tests and the second scenario run used this worktree.

| # | Command (paths shortened) | Observed |
|---|---|---|
| 1 | `bash scripts/install_local.sh --home $T/home --principal operator-synth --namespace alpha` in a tree with no `node_modules` | exit 0 in 1.3 s. The script ran `npm ci --ignore-scripts` (95 packages), initialized `cortex.sqlite`, wrote `scope.json` and `mcp.json`. All three files exist, are non-empty, mode 0600, in a 0700 directory. It printed the `claude mcp add` command. |
| 2 | `bash scripts/offline_check.sh` (in the clean copy) | exit 0. Mode 2 (strace) was chosen. Output: `trace: 0 IPv4/IPv6 network call(s), 0 successful connect(s)` and `PASS: offline store scenario completed with zero IPv4/IPv6 connections`. A loopback canary was refused by the injection (`ENETUNREACH`) before the scenario ran. |
| 3 | `CORTEX_OFFLINE_MODE=namespace bash scripts/offline_check.sh` | exit 2: `unshare --user --net is not permitted here`. That message comes from the script's probe, which runs `unshare --user --map-current-user --net`. That variant fails writing `/proc/self/uid_map` (Operation not permitted) while `kernel.apparmor_restrict_unprivileged_userns = 1` on this host. The probe fails, but the namespace itself is available: see step 8. No sudo was used. |
| 4 | `npm ci --ignore-scripts && npm test` (worktree) | exit 0. 311 tests, 311 pass, 0 fail, 0 cancelled, 0 skipped, 19.6 s. |
| 5 | Full SC-006 CLI scenario in the clean copy, under `strace -f -ff -e trace=connect,sendto,sendmsg,sendmmsg -e inject=connect:error=ENETUNREACH`: `node ... scripts/sc006_scenario.ts <empty dir>` | exit 0, `result: PASS`. 11 steps PASS, 1 step `NOT_RUN` (`index_rebuild`, see Deviations). The trace (204 per-process files) had **0** lines with `AF_INET` or `AF_INET6`. The receipt printed `commit: unknown` because `git archive` has no `.git`. |
| 6 | The same scenario in this worktree, same strace wrapper, after a loopback canary showed the injection works | exit 0, `result: PASS`, `commit: 879a6fd82e692174f04c4b953b334c3515ab11a5`, `worktree_clean: true`. 11 PASS, 1 `NOT_RUN`. 0 `AF_INET`/`AF_INET6` lines. |
| 7 | A direct observation script (kept outside the repository, not committed, **not saved: this step cannot be reproduced from this receipt**) using the `Store` API on a temporary database, synthetic text `release readiness checklist` in two namespaces | Results in the next section. The reproducible evidence for the same behaviour is in `tests/index_rebuild.test.ts` and `tests/fts_namespace_isolation.test.ts` (step 4). |
| 8 | Added in review round 1. Full scenario in a clean `git archive` copy with a real network namespace and no uid map: `unshare --user --net sh -c '<canary>; node scripts/sc006_scenario.ts <empty dir>'`. The canary is `net.connect(80, "1.1.1.1")` | Inside: uid 65534, interfaces: `lo` only (from `/proc/net/dev`). Canary: `ENETUNREACH`. Scenario: exit 0, `result: PASS`, 11 steps PASS, 1 step `NOT_RUN` (`index_rebuild`, Deviation 3). `commit: unknown` (no `.git` in the copy). The copy was the branch tree after the review-fix test commit, with the scenario code unchanged from `879a6fd` |

Fixtures: the scenario fixtures of `scripts/sc006_scenario.ts` (scopes `operator`/`alpha` and `operator`/`beta`; observation `fixture:sc006/observation-1`, text "Synthetic release readiness note for the SC-006 scenario."; query "RELEASE READINESS"; reason "synthetic withdrawal"), and, for step 7, scopes `operator`/`alpha` and `operator`/`beta` with source refs `fixture:g1/*`.

## Namespace filtering before retrieval (step 7)

- Identical text in `alpha` and `beta`: each scope's `search` returned exactly its own record id.
- The index is one FTS5 table per namespace: `fts_ns_1` (alpha) and `fts_ns_2` (beta), mapped through the `namespaces` table. A `MATCH 'readiness'` on each table returned 1 row, its own. Table names carry an integer id, not namespace text.
- After adding 40 more matching records to `beta`, `beta` search returned 41 hits and `alpha` still returned its own record. The script printed the `alpha` bm25 score with six decimals only (-0.000001 both times), which has too little resolution to conclude whether it changed. This receipt makes no claim about bm25 invariance. The regression proof for it is the bm25 test in `tests/fts_namespace_isolation.test.ts` ("bm25 of a namespace A record is identical with 0 and with 50 matching records in B"), part of the 311 passing tests.
- A `beta` revoke of the `alpha` record id returned `NOT_FOUND`, and `alpha` still returned its record.

## Revocation, restore and integrity (step 7, and scenario steps)

- Duplicate `observe` with the same key and payload returned the identical receipt, one record. The same key with different text returned `CONFLICT`.
- Revoke at version 1 returned version 2. A second revoke with `expected_version: 1` returned `STALE_VERSION`, with no third version. In the scenario, the competing stale revoke left the version at 2.
- After the revoke the record was out of `search` immediately, and its row was already gone from the `alpha` index (0 matches before any rebuild). After closing and reopening the store: 0 hits. After `rebuildIndex('alpha')`: 0 hits, 0 rows in the index. After dropping `fts_ns_1` by hand and reopening: the table was recreated and `alpha` still returned 0 hits, `beta` 41.
- Export of `alpha`: one record at version 2, with `withdrawn_at` set, its `source_ref` preserved, one record hash, `schema_version` 1 and a bundle `sha256`.
- Restore into an empty database: `{restored: 1}`, the re-export equals the bundle byte for byte, 0 ordinary hits.
- Damaged bundles, each restored into a fresh empty database: an altered `source_ref`, a cleared `withdrawn_at`, a lowered `version`, removed record hashes and `schema_version` 99 all returned `INVALID_BUNDLE` and left 0 records in the target. A second restore into a non-empty target returned `TARGET_NOT_EMPTY` and left its 1 record. The unsupported schema version returns the generic `INVALID_BUNDLE`, not a separate code.

## Acceptance checks

The exact list is the six items of the SC-006 "Acceptance" section, plus the G1 evidence named in the ROADMAP (clean install, reproducible tests, ACL-before-retrieval, revocation and restore evidence, no model or network required) and the EC-02 limits (one task, four hours, zero paid calls, synthetic fixtures, offline after provisioning).

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | A clean install runs the full scenario with network denied and no GPU or model dependencies | **Met** | Current evidence: the "Final run" section, on one commit (F1 to F5). History: steps 1, 8, 2, 5, 6 (at `879a6fd`). Step 8 ran the full scenario in a real network namespace (`unshare --user --net`, only `lo`, canary `ENETUNREACH`). Steps 2, 5 and 6 add a second, independent denial: strace `connect()` injection with a trace showing 0 IPv4/IPv6 `connect`/`sendto`/`sendmsg`/`sendmmsg` calls. Only the `scripts/offline_check.sh` namespace mode could not run, because its probe needs `--map-current-user` (step 3, Deviation 4). Provisioning (`npm ci`) is outside the offline claim, see Deviations. |
| 2 | Identical text in two namespaces yields only the caller's records and counts. Unauthorized revoke changes zero records | **Met** | Scenario steps `search_each_scope` and `revoke_from_foreign_scope` PASS. Step 7 observations above |
| 3 | Duplicate ingestion produces one durable record. A competing stale revocation creates no extra version | **Met** | Scenario steps `duplicate_ingest`, `revoke_stale_version`, `competing_stale_revocation` PASS. Step 7 |
| 4 | After revocation, restart and index rebuild, the record stays out of ordinary results | **Met by the recorded scenario and by the reproducible tests** | Current evidence: Final run F5 at `5a74c80`: the scenario step `index_rebuild` is PASS (index rebuilt, 12 steps PASS, 0 `NOT_RUN`), and restart is PASS. Details in Re-run R2. The tests `tests/index_rebuild.test.ts` and `tests/fts_namespace_isolation.test.ts` are in the 318 passing tests (F4). History: at `879a6fd` the step was `NOT_RUN` (Deviation 3) and the criterion rested on tests only |
| 5 | Export and restore preserve source references, versions and revocation. A damaged bundle leaves the target empty | **Met** | Scenario steps `export`, `restore_into_empty`, `restore_damaged_bundle` PASS. Step 7 |
| 6 | Evidence records commit, OS/architecture, install steps, commands, fixtures and observed results. Linux ARM64 stays unverified | **Met by this receipt** | Commit, OS, architecture, Node, SQLite, steps, commands, fixtures and results above. ARM64: unverified |
| — | Reproducible tests | **Met** | Final run F4: 318/318 (history: step 4, 311/311) |
| — | EC-02 limits (zero paid calls, synthetic fixtures, one task) | **Met** | Budget row. Deviations 1 and 2 are the only network effects |

Misses and failures: none of the six criteria failed. At `879a6fd` criterion 4 rested on tests because the scenario skipped the rebuild step (Deviation 3); the Final run closes that, with `index_rebuild` PASS. Review round 1 corrected an earlier claim that a network namespace was unavailable: it is available, and step 8 used it.

## Deviations

1. **Provisioning touched the registry, and what it fetched was not isolated.** `npm ci --ignore-scripts` ran in step 1 and step 4 with npm's default audit on. Both took about 1 s for 95 packages, which suggests a local npm cache, but I did not check whether the registry was contacted. Treat it as possible network use by provisioning, which EC-02 allows before the offline run. Nothing ran offline-denied during provisioning.
2. **I ran `npm audit` once, unasked.** It queries the registry (read-only metadata, no data of ours sent). It reported 1 high-severity finding: `cross-spawn` 7.1.0, reached through `@modelcontextprotocol/sdk` 1.32.2, advisory GHSA-w3gc-668g-rf8f (command injection on Windows only). Not fixed here, since a dependency change is outside the grant. The finding is recorded for the owner. The advisory text comes from `npm audit` output and was not checked against the advisory page.
3. **The scenario script reports PASS while one step is `NOT_RUN`.** `scripts/sc006_scenario.ts` still has a placeholder `index_rebuild` step saying "No index rebuild command exists at this commit; the step is added by cortex-fts5-namespace-index". That PR (#47) is merged, so the text is stale, and the CLI still has no rebuild command (rebuild is `Store.rebuildIndex` and the rebuild-on-open path). The overall `result: PASS` does not count `NOT_RUN`. **Proposed fix, not made in this branch:** replace the placeholder with a real step. For example, drop the namespace index (or call a new rebuild command) and reopen, then assert 0 hits for the revoked record, and make `result` fail or say `PASS_WITH_GAPS` while any step is `NOT_RUN`. Run it in a separate EC-02 cycle.
4. **The namespace mode of `offline_check.sh` could not run, although the namespace is available.** The script's probe uses `unshare --user --map-current-user --net`, which `kernel.apparmor_restrict_unprivileged_userns = 1` denies. `unshare --user --net` without a uid map works (step 8). The first version of this receipt wrongly took the probe failure for an unavailable namespace. **Proposed fix, not made in this branch:** make `offline_check.sh` also try `unshare --user --net` without a uid map, or fall back to it when the mapped variant fails. Run it in a separate EC-02 cycle.
5. **`offline_check.sh` itself covers only `tests/offline_smoke.ts`**, a short store scenario. The full CLI scenario ran under the same strace method by my own command (steps 5 and 6), not through that script.
6. The first scenario receipt (step 5) says `commit: unknown`, because the install copy had no `.git`. Step 6 supplies the commit.
7. A first draft of my observation script failed on a quoting error and was fixed and rerun; the results above are from the successful run. No test or source file was changed.
8. Branch: a scratch branch was created by mistake at the start and deleted before any commit. The work is on the branch named above.

## Re-run

*History: recorded at `5ac3c1b`, before the final run. The final run supersedes it as the evidence for criterion 1.*

Cycle EC-02, fourth task, closing Deviations 3 and 4. Run on 2026-12-08, from 08:40:10Z, on branch `agent/test-20261208-cortex-guion-g1` at commit `5ac3c1b64c373c4b4f3f559fa279a5b418e0ed47` (worktree clean), Linux x86_64, Node v22.23.3. Paid calls: 0. Fixtures: synthetic only. This section changes none of the earlier observations. Deviations 3 and 4 above stay as written, as the record of what was seen at `879a6fd`.

| # | What | Observed |
|---|---|---|
| R1 | Full SC-006 scenario inside `unshare --user --net sh -c '<canary>; node scripts/sc006_scenario.ts <empty dir>'`, in this worktree | Inside: uid 65534, interfaces: `lo` only. Canary `net.connect(80, "1.1.1.1")`: `ENETUNREACH`. Scenario exit 0, `result: PASS`, `commit` `5ac3c1b64c373c4b4f3f559fa279a5b418e0ed47`, `worktree_clean: true`. 12 steps PASS, 0 `NOT_RUN`, 0 FAIL |
| R2 | The `index_rebuild` step inside R1 | Before: index rows alpha 0, beta 1. After deleting both index tables from the database file: no index table for either namespace. After the next CLI search (write open rebuilds from records): alpha 0, beta 1 rows. The four searches (limit 50, both scopes) before and after are identical. Alpha: 0 hits (revoked record stays out). Beta: exactly its own record id |
| R3 | `bash scripts/offline_check.sh` (auto) on this host | exit 2, nothing run: `FAIL CLOSED: the namespace probe 'unshare --user --net --map-current-user -- true' failed ...`, and a hint that `CORTEX_OFFLINE_MODE=strace` runs the weaker path. This is the host that denies the mapped variant (Deviation 4), so the script now stops instead of silently using strace |
| R4 | `CORTEX_OFFLINE_MODE=strace bash scripts/offline_check.sh` | exit 0. Output says `mode 2 (strace), WEAKER than mode 1`, `0 IPv4/IPv6 network call(s)`, and `PASS (weaker path) ... network attempts are detected, not denied, so this is not a namespace-isolated result` |
| R5 | `npm ci --ignore-scripts && npm test`, `python3 scripts/validate_repo.py`, `python3 scripts/pr_plan.py --base origin/main --body-file <draft>` | recorded in the PR hand-off, not repeated here |

What changed in the code:

- Deviation 3: `scripts/sc006_scenario.ts` now runs `index_rebuild` for real (delete, rebuild from the store, compare). `tests/sc006_acceptance.test.ts` asserts it is PASS with the observed index counts, and that no step is `NOT_RUN`. I did not add a `PASS_WITH_GAPS` result: no step is `NOT_RUN` any more, and the first proposal for it is left open.
- Deviation 4: `scripts/offline_check.sh` in auto mode fails closed (exit 2) when the `--map-current-user` probe fails. It does not fall back to the unmapped namespace, because `scripts/test_offline.sh` itself needs the mapped variant. The unmapped run is done by hand (R1). Strace mode only runs when requested and says in its output that it is weaker. `tests/offline_check_probe.test.ts` covers both with a stub `unshare`.

Failures and misses recorded:

- The new tests were committed failing first (commit "tests en rojo"): 3 of 3 failed as expected.
- After the scenario change, `tests/sc006_acceptance.test.ts` failed with `32 CLI commands exceed the outer guard`. The guard `MAX_CLI_COMMANDS` was raised from 28 to 32. The scenario itself was PASS.
- The first full run of `npm test` had 1 failure of 318: my own strace-wording test expected `not deny` while the script said `not denied`. The test was fixed to match the output.
- The namespace mode of `offline_check.sh` still cannot pass on this host (R3), by design. It was not run end to end through `test_offline.sh` here, so that path has no new observation. Linux ARM64 stays unverified.

## Final run

Added to close the review finding that criterion 1 had no evidence on a single commit. This section is the current evidence for criterion 1. The earlier sections (steps 1 to 8 at `879a6fd`, the Re-run at `5ac3c1b`) stay as history.

**Tested commit: `5a74c8035a38fdedab029c6637b45df333868e2d`.** This receipt cannot cite its own commit. The commits after the tested tree (`5a74c80`) change only this receipt, `CHANGELOG.md` and `tests/g1_acceptance_receipt.test.ts` (3 tests that read this receipt). No script or `src/` file changed after the run: `git diff 5a74c80 HEAD -- scripts src` is empty. At HEAD `npm test` runs 321 tests: the 318 of the tested tree plus those 3.

- Date: 2026-12-08, from 09:27:58Z to 09:28:43Z. Linux x86_64, Node v22.23.3, SQLite 3.51.3. Paid calls: 0. Fixtures: synthetic only.
- Setup: a fresh `git clone --no-hardlinks` of this worktree into a new temporary directory, `git checkout --detach 5a74c80`. Worktree clean, no `node_modules`. Every command below ran in that clone, in order.

| # | Command | Observed |
|---|---|---|
| F1 | `bash scripts/install_local.sh --home <T>/home --principal operator-synth --namespace alpha` | Ran `npm ci --ignore-scripts` (95 packages, about 1 s total), initialized `cortex.sqlite`, wrote `scope.json` and `mcp.json`. The three files are mode 0600 in a 0700 directory. It printed the `claude mcp add` command. Completed without error |
| F2 | `bash scripts/offline_check.sh` | exit 2, `FAIL CLOSED`: the `--map-current-user` probe failed on this host (AppArmor), nothing was run. This is the designed behaviour, not a pass |
| F3 | `CORTEX_OFFLINE_MODE=strace bash scripts/offline_check.sh` | exit 0. `mode 2 (strace), WEAKER than mode 1`, `0 IPv4/IPv6 network call(s), 0 successful connect(s)`, `PASS (weaker path)`. Network attempts are detected, not denied, so this is not a namespace-isolated result |
| F4 | `npm ci --ignore-scripts && npm test` | exit 0. 318 tests, 318 pass, 0 fail, 0 cancelled, 0 skipped, about 19 s. `npm ci` printed an audit notice (the `cross-spawn` finding of Deviation 2); nothing was changed |
| F5 | `unshare --user --net sh -c '<id; interfaces; canary; node scripts/sc006_scenario.ts <empty dir>>'` | Inside: uid 65534, interfaces: `lo` only, canary `net.connect(80, "1.1.1.1")` gave `ENETUNREACH`. Scenario exit 0, `result: PASS`, `commit` `5a74c8035a38fdedab029c6637b45df333868e2d`, `worktree_clean: true`. 12 steps PASS, 0 `NOT_RUN`, 0 FAIL, including `index_rebuild` |

Notes and misses:

- The scenario ran twice in the same clone and namespace setup. The first run exited 0 with `result: PASS`, but my output was truncated to the last lines, so I reran it capturing the whole report. F5 is that second run.
- F2 does not show namespace isolation through the script. The isolation evidence is F5, run by hand with the unmapped `unshare --user --net`. `offline_check.sh` in namespace mode still has no end-to-end observation on this host. Linux ARM64 stays unverified.
- `python3 scripts/validate_repo.py` and `scripts/pr_plan.py` were not part of this clean-clone run. They are run on the PR branch and reported in the hand-off.

Criterion 1 on one commit: **met** at `5a74c80` (clean install F1, full scenario in a real network namespace F5, 318/318 tests F4, strace path F3), with the F2 limit above. The decision on G1 stays with the owner.

## Proposal

All six SC-006 acceptance criteria are met on the tested commit `5a74c80` (Final run), on Linux x86_64: 12 scenario steps PASS including `index_rebuild` (index rebuilt), 318 tests pass, and the automatic offline check fails closed when the namespace probe fails. Criterion 1 was met in a real network namespace (F5). **I propose that G1 can be considered met.** The decision is the owner's. This receipt does not change the status of G1, the ROADMAP or the SC-006 approval receipt (which still says "G1 is not met"). Limits that stay: Linux ARM64 is unverified, and the namespace mode of `offline_check.sh` has no end-to-end observation on this host (F2).

## Open decisions

- Owner: accept or reject G1 on this evidence.
- Owner: whether `offline_check.sh` should also support an unmapped namespace. It now fails closed in auto mode (Deviation 4 is closed as failing closed, not as a fallback).
- Owner: the `cross-spawn` finding (Deviation 2) and the `node:sqlite` experimental status stay open.
- Ordering of `search` by relevance or by date, and case folding for non-ASCII text, are still pending (see the SC-006 approval receipt).
- Linux ARM64 is unverified.

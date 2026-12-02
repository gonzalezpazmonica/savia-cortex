# Mutation audit of scripts/test_offline.sh

**Date:** 2026-11-30 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, bash, util-linux 2.41.3, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the offline guard (`bash scripts/test_offline.sh`, 25 lines). The guard refuses to run outside Linux or without `unshare` (exit 2). It compares the network namespace before and after `unshare`, walks `/proc/net/dev`, prints a verification line and runs `tests/offline_smoke.ts` through `exec`. The audit mutated the script by hand and ran `npm test` once per mutant. The method and format follow the validate_repo.py audit of PR #33. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `scripts/` has no diff on this branch.

This host forbids unprivileged user and network namespaces (`unshare --user --map-current-user --net true` fails with "write /proc/self/uid_map: Operation not permitted"). The tests therefore replace `bash`, `readlink`, `uname`, `unshare` and `node` on `PATH` with thin wrappers or bash fakes, as the PR #22 test does. No test opens or closes a real network.

## Union under test

A detached worktree at the base commit received the PR #22 test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed. The tests on main do not invoke the guard, so every kill below comes from the PR #22 file or the new file.

| PR | Branch | SHA | Test file |
|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts |
| #22 | `origin/agent/verification-20261129-cortex-offline-guard-tests` | `7f997dc52921ee3ddf2183c4dd695226f7a30aff` | offline_guards.test.ts |

The unmutated union passes 7 of 7 tests. With `tests/offline_guard_mutation_survivors.test.ts` added it passes 11 of 11.

## Score

NO_PROBABLE_AQUÍ mutants (see below) are outside the denominator and counted separately.

| Suite | Killed | Survived | Equivalent | NO_PROBABLE_AQUÍ | Score (killed / non-equivalent) | Raw (killed / probeable) |
|---|---|---|---|---|---|---|
| Union before this audit | 17 | 6 | 5 | 9 | 17/23 = 73.9 % | 17/28 = 60.7 % |
| Union + `tests/offline_guard_mutation_survivors.test.ts` | 22 | 1 | 5 | 9 | 22/23 = 95.7 % | 22/28 = 78.6 % |

The one remaining survivor, M16, is left open as a DECISION (see below). On this branch alone (main tests plus the new file, without PR #22), each of the five killed survivors was rerun and failed exactly the one new test that names it. M14 and M16 still pass there.

## Mutants

Every mutant replaces one exact fragment that occurs once in `scripts/test_offline.sh`. A mutant counts as killed when `npm test` exits non-zero.

| ID | Area | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | outer options | `-e` dropped from `set -euo pipefail` | **survived** → killed | offline_guard_mutation_survivors.test.ts: M01/M04: the guard stops when it cannot read the host network namespace |
| M02 | outer options | `-u` dropped | equivalent | — |
| M03 | outer options | `pipefail` dropped | equivalent | — |
| M04 | outer options | `set -euo pipefail` removed | **survived** → killed | offline_guard_mutation_survivors.test.ts: M01/M04: the guard stops when it cannot read the host network namespace |
| M05 | platform | `!= Linux` → `== Linux` | killed | offline_guards.test.ts: offline check refuses to run outside Linux (+1) |
| M06 | platform | `\|\|` → `&&` between the two checks | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH (+1) |
| M07 | platform | `command -v unshare` check removed | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH |
| M08 | platform | `!` before `command -v unshare` removed | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH (+1) |
| M09 | platform | `>/dev/null` dropped from `command -v` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M10 | platform | `exit 2` → `exit 1` | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH (+1) |
| M11 | platform | `exit 2` → `exit 0` | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH (+1) |
| M12 | platform | refusal message on stdout | killed | offline_guards.test.ts: offline check refuses to run without unshare on PATH (+1) |
| M13 | unshare flags | `--net` dropped | **survived** → killed | offline_guard_mutation_survivors.test.ts: M13: the guard asks unshare for a new network namespace |
| M14 | unshare flags | `--user` dropped | equivalent | — |
| M15 | unshare flags | `--user --map-current-user` dropped | **survived** → killed | offline_guard_mutation_survivors.test.ts: M15: the guard asks unshare for an unprivileged user namespace |
| M16 | unshare flags | `--map-current-user` dropped | **survived** (DECISION) | — |
| M17 | unshare flags | `--` separator dropped | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M18 | host namespace | outer `readlink` of `ns/user` instead of `ns/net` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M19 | inner options | `-e` dropped from inner `bash -euo pipefail` | **survived** → killed | offline_guard_mutation_survivors.test.ts: M19: the guard stops when it cannot read the isolated network namespace |
| M20 | inner options | `-u` dropped from inner bash | equivalent | — |
| M21 | isolated namespace | inner `readlink` of `ns/user` instead of `ns/net` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M22 | namespace compare | `==` → `!=` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M23 | namespace compare | `"$1"` → `"$2"` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M24 | namespace compare | `exit 1` → `exit 0` when the namespace is unchanged | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M25 | namespace compare | namespace message on stdout | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M26 | positional argument | `"$host_net_namespace"` not passed | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M27 | positional argument | `cortex-offline` (`$0`) dropped, host namespace becomes `$0` | killed | offline_guards.test.ts: offline check fails when unshare does not create a new network namespace |
| M28 | interfaces | `!= lo` → `== lo` | NO_PROBABLE_AQUÍ | — |
| M29 | interfaces | `-n "$counters"` check removed | NO_PROBABLE_AQUÍ | — |
| M30 | interfaces | whitespace not stripped from the interface name | NO_PROBABLE_AQUÍ | — |
| M31 | interfaces | `exit 1` → `exit 0` on an unexpected interface | NO_PROBABLE_AQUÍ | — |
| M32 | interfaces | loop reads `/dev/null` instead of `/proc/net/dev` | NO_PROBABLE_AQUÍ | — |
| M33 | printf | verification line on stderr | NO_PROBABLE_AQUÍ | — |
| M34 | printf | `uname -m` → `uname -s` | NO_PROBABLE_AQUÍ | — |
| M35 | exec | `exec node` → `node` | equivalent | — |
| M36 | exec path | `tests/offline_smoke.ts` → `tests/reference.test.ts` | NO_PROBABLE_AQUÍ | — |
| M37 | exec | `--experimental-strip-types` dropped | NO_PROBABLE_AQUÍ | — |

## Equivalent mutants

- **M02.** The only expansion in the outer script is `$host_net_namespace`, assigned on line 10 before its use on line 25. If the assignment fails, `-e` exits first.
- **M03.** The outer script has no pipeline, so `pipefail` changes nothing.
- **M14.** In util-linux `unshare`, `--map-current-user` implies `--user` (`man unshare`, 2.41.3). Without `--user`, the command still creates the user namespace.
- **M20.** The inner script expands `$1`, which the outer script always passes, `isolated_net_namespace`, which is assigned before use, and `interface`/`counters`, which `read` always sets. `-u` never fires.
- **M35.** Without `exec`, the inner bash waits for node and exits with its status because node is the last command. Stdout, stderr and exit status are the same. Only the process tree and signal delivery differ, and no document fixes them.

## NO_PROBABLE_AQUÍ

Every test here reaches the inner script only through a fake `unshare` that runs it in the host namespace. The PR #22 test stops at the namespace comparison. A fake `readlink` that reports two different namespaces would reach the interface loop, but that loop then reads the host's `/proc/net/dev`. On this host it lists `eno1`, `wlo1`, `docker0` and `tailscale0`, so the guard always fails closed there and never reaches `printf` or `exec`.

- **M28–M32 (interface loop).** Killing these needs a `/proc/net/dev` with only `lo` and one with an extra interface. That means a host that allows unprivileged user and network namespaces, or a mount namespace that bind-mounts a synthetic file over `/proc/net/dev`, which also needs namespaces. The "unexpected network interface" branch without a simulated `/proc/net/dev` is already an open DECISION of this batch, so this audit adds no host-dependent test for it.
- **M33, M34, M36, M37 (verification line and `exec`).** These need the loop to pass, so they need the same loopback-only namespace. On such a host, a run of `bash scripts/test_offline.sh` that checks its stdout and its exit status would kill M33, M34 and M36. M37 only dies on Node.js before 22.18, which did not yet strip types by default. The engines floor is 22.13.0, but the CI Node.js 22.23.3 runs `.ts` files without the flag.

## Survivors and the tests that now kill them

None of the survivors revealed a defect, so there is no HALLAZGO. The new tests use their own sandbox and do not import the PR #22 file. They pass on origin/main without PR #22.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M01, M04 | docs/plans/reference-preview.md says the script "verifies that the network namespace differs from the host". With `set -e`, a failed host `readlink` stops the guard before `unshare`. Without it, the host namespace becomes the empty string, any isolated namespace "differs" and the guard goes on unverified. | M01/M04: the guard stops when it cannot read the host network namespace |
| M19 | Same sentence, isolated side. With the inner `-e`, a failed inner `readlink` stops the guard. Without it, the empty isolated value "differs" from the host and the guard goes on to the interface loop. On a loopback-only host it would go on to node. | M19: the guard stops when it cannot read the isolated network namespace |
| M13 | The guard must create a new network namespace (reference-preview: "the network namespace differs from the host"; v0.1 R1: "a second run with networking denied"). The test requires `--net` or `-n` before `--` in the `unshare` argv. | M13: the guard asks unshare for a new network namespace |
| M15 | reference-preview: "The host must allow unprivileged user and network namespaces", and R1 requires an "unprivileged process". The test accepts any option that creates a user namespace (`--user`, `-U`, `--map-current-user`, `-c`, `--map-root-user`, `-r`), so it does not kill the equivalent M14. | M15: the guard asks unshare for an unprivileged user namespace |

## DECISION: M16, `--map-current-user`

M16 keeps `--user --net` but drops the uid/gid mapping. The inner process would then run as the overflow user (65534) inside the new user namespace. Whether `tests/offline_smoke.ts` still passes then depends on the permissions of `TMPDIR` and of the checkout. Neither reference-preview, R1 nor any contract says the scenario must run under the caller's mapped identity. A test that requires the flag would make that choice, so this audit leaves M16 as a survivor and adds no test for it.

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then `git show origin/agent/verification-20261129-cortex-offline-guard-tests:tests/offline_guards.test.ts > <dir>/tests/offline_guards.test.ts`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed below to `scripts/test_offline.sh`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.
4. Copy `tests/offline_guard_mutation_survivors.test.ts` into `<dir>/tests/` and repeat step 3 for the after score.

The tests need bash, readlink and uname on `PATH` and a writable temporary directory. They need no namespaces, network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `scripts/test_offline.sh` and its replacement. `⏎` marks a newline.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `set -euo pipefail` | `set -uo pipefail` |
| M02 | `set -euo pipefail` | `set -eo pipefail` |
| M03 | `set -euo pipefail` | `set -eu` |
| M04 | `set -euo pipefail⏎` | (deleted) |
| M05 | `!= Linux ]]` | `== Linux ]]` |
| M06 | `]] \|\| ! command` | `]] && ! command` |
| M07 | ` \|\| ! command -v unshare >/dev/null` | (deleted) |
| M08 | `! command -v unshare` | `command -v unshare` |
| M09 | `command -v unshare >/dev/null` | `command -v unshare` |
| M10 | `  exit 2⏎` | `  exit 1⏎` |
| M11 | `  exit 2⏎` | `  exit 0⏎` |
| M12 | `util-linux unshare." >&2` | `util-linux unshare."` |
| M13 | `--user --map-current-user --net --` | `--user --map-current-user --` |
| M14 | `--user --map-current-user --net --` | `--map-current-user --net --` |
| M15 | `--user --map-current-user --net --` | `--net --` |
| M16 | `--user --map-current-user --net --` | `--user --net --` |
| M17 | `--net -- bash` | `--net bash` |
| M18 | `host_net_namespace=$(readlink /proc/self/ns/net)` | `host_net_namespace=$(readlink /proc/self/ns/user)` |
| M19 | `bash -euo pipefail -c` | `bash -uo pipefail -c` |
| M20 | `bash -euo pipefail -c` | `bash -eo pipefail -c` |
| M21 | `isolated_net_namespace=$(readlink /proc/self/ns/net)` | `isolated_net_namespace=$(readlink /proc/self/ns/user)` |
| M22 | `== "$1" ]]` | `!= "$1" ]]` |
| M23 | `"$1" ]]` | `"$2" ]]` |
| M24 | `namespace." >&2⏎    exit 1` | `namespace." >&2⏎    exit 0` |
| M25 | `new network namespace." >&2` | `new network namespace."` |
| M26 | `' cortex-offline "$host_net_namespace"` | `' cortex-offline` |
| M27 | `' cortex-offline "$host_net_namespace"` | `' "$host_net_namespace"` |
| M28 | `!= lo ]]` | `== lo ]]` |
| M29 | `-n "$counters" && ` | (deleted) |
| M30 | `"${interface//[[:space:]]/}"` | `"$interface"` |
| M31 | `network interface." >&2⏎      exit 1` | `network interface." >&2⏎      exit 0` |
| M32 | `done < /proc/net/dev` | `done < /dev/null` |
| M33 | `"$(uname -m)" "$(node --version)"` | `"$(uname -m)" "$(node --version)" >&2` |
| M34 | `"$(uname -m)"` | `"$(uname -s)"` |
| M35 | `exec node` | `node` |
| M36 | `tests/offline_smoke.ts` | `tests/reference.test.ts` |
| M37 | `node --experimental-strip-types tests` | `node tests` |

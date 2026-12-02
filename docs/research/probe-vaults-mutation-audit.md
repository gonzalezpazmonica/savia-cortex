# Mutation audit of scripts/probe_vaults.py

**Date:** 2026-11-30 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, Python 3.14.4, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the Vaults projection probe (`scripts/probe_vaults.py`, 52 lines). The probe runs a selected Vaults search CLI against two synthetic projections with an isolated environment, checks the JSON hit format and compares the hits before and after one projection file is withdrawn. The audit mutated the script by hand and ran `npm test` once per mutant. The method and format follow the validate_repo.py audit of PR #33. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `scripts/` has no diff on this branch.

Every test uses a synthetic Vaults CLI written by the test. No real Vaults build, network or model is involved.

## Union under test

A detached worktree at the base commit received the PR #23 test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed. The tests on main do not invoke the probe, so every kill below comes from the PR #23 file or the new file.

| PR | Branch | SHA | Test file |
|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts |
| #23 | `origin/agent/verification-20261129-cortex-probe-vaults-tests` | `995869d892beded565682d18f64477d3cf5a238f` | probe_vaults.test.ts |

The unmutated union passes 13 of 13 tests. With `tests/probe_vaults_mutation_survivors.test.ts` added it passes 20 of 20.

## Score

| Suite | Killed | Survived | Equivalent | Score (killed / non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|
| Union before this audit | 27 | 7 | 2 | 27/34 = 79.4 % | 27/36 = 75.0 % |
| Union + `tests/probe_vaults_mutation_survivors.test.ts` | 34 | 0 | 2 | 34/34 = 100 % | 34/36 = 94.4 % |

On this branch alone (main tests plus the new file, without PR #23), the new file kills all 7 survivors by itself. Each of those mutants was rerun against the branch, and each failed the new test that names it. M26 also fails the M12, M23 and M24 tests, because their synthetic CLI matches the query term against the file content.

## Mutants

Every mutant replaces one exact fragment that occurs once in `scripts/probe_vaults.py`. A mutant counts as killed when `npm test` exits non-zero. "Survives" means the union passed with the mutant applied.

| ID | Area | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | argv | `search` subcommand dropped | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment and never sees caller variables |
| M02 | argv | query `readiness` -> `release` | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M03 | argv | `--json` dropped | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M04 | argv | `--path` gets the directory name, not its full path | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes with separate scopes and refreshed results (+9) |
| M05 | argv | `str(directory)` -> `directory` | equivalent | — |
| M06 | subprocess | `check=True` -> `check=False` | killed | probe_vaults.test.ts: a CLI that exits non-zero fails even when its output looks correct |
| M07 | subprocess | `capture_output=False` | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+9) |
| M08 | subprocess | `text=True` -> `text=False` | equivalent | — |
| M09 | environment | `env=None` (inherit the caller environment) | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M10 | environment | caller environment merged under the isolated keys | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M11 | environment | `PATH` key dropped | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M12 | environment | `PATH` set to an empty string | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M12: a bare Vaults command name is resolved through the caller PATH |
| M13 | environment | `HOME` -> `<root>/home` | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M14 | environment | `XDG_CACHE_HOME` -> `<root>` | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M15 | environment | `SAVIA_SEARCH_CACHE` -> `<root>/cache` (shared with XDG) | killed | probe_vaults.test.ts: the CLI runs with only the isolated environment… |
| M16 | format | top-level list check removed | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M16: a JSON object without keys is not accepted as an empty hit list |
| M17 | format | per-hit object check removed | killed | probe_vaults.test.ts: unexpected JSON search format is rejected: a hit that is not an object |
| M18 | format | path type check -> `"path" in hit` | killed | probe_vaults.test.ts: …a hit whose path is not a string (+1) |
| M19 | format | path check removed | killed | probe_vaults.test.ts: …a hit without path (+2) |
| M20 | format | `any(` -> `all(` | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+2) |
| M21 | format | `or` -> `and` between list and hit checks | killed | probe_vaults.test.ts: …a hit that is not an object (+3) |
| M22 | format | empty stdout parsed as `[]` | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M22: empty CLI output is not accepted as an empty hit list |
| M23 | order | `sorted(...)` -> list in CLI order | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M23: observed hit paths are printed sorted, whatever order the CLI returns |
| M24 | order | `sorted(...)` -> sorted set (duplicates merged) | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M24: duplicate hits are kept and fail the probe |
| M25 | arguments | `nargs="+"` -> `nargs="*"` | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M25: the probe refuses to run without a Vaults command |
| M26 | projections | query term removed from the synthetic file content | **survived** → killed | probe_vaults_mutation_survivors.test.ts: M26: both synthetic projections contain the query term of a lexical search (+3) |
| M27 | withdrawal | `source.unlink()` removed | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+2) |
| M28 | withdrawal | `second.md` withdrawn instead of `first.md` | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+3) |
| M29 | verdict | `before` check removed | killed | probe_vaults.test.ts: a CLI that mixes scopes fails the probe even when results after withdrawal look right |
| M30 | verdict | `after` check removed | killed | probe_vaults.test.ts: a CLI with a stale cache after withdrawal fails the probe |
| M31 | verdict | expected `after` -> `[["first.md"], ["second.md"]]` | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+2) |
| M32 | exit code | `else 1` -> `else 0` | killed | probe_vaults.test.ts: a CLI that mixes scopes fails the probe… (+1) |
| M33 | verdict | `and` -> `or` between `before` and `after` | killed | probe_vaults.test.ts: a CLI that mixes scopes fails the probe… (+1) |
| M34 | cleanup | `TemporaryDirectory` -> `mkdtemp` without removal | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+5) |
| M35 | output | `print(json.dumps(result))` -> `print(result)` | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+2) |
| M36 | order | `after` queries scopes in reverse order | killed | probe_vaults.test.ts: a correct synthetic Vaults CLI passes… (+3) |

Not mutated: `timeout=15` and whether a traceback is shown on a format error or a non-zero exit. Both are open decisions of this batch, so no test fixes them.

## Equivalent mutants

| ID | Why no test can kill it |
|---|---|
| M05 | `subprocess.run` accepts `os.PathLike` arguments and converts them with `os.fspath`, so the CLI receives the same argv string. |
| M08 | `json.loads` accepts `bytes` and detects UTF-8, UTF-16 or UTF-32. The hit paths are `str` either way. `CalledProcessError` does not print the captured output. The two variants differ only when the locale encoding is not UTF-8 and the output is not ASCII. Python 3.7+ coerces the C locale to UTF-8 (PEP 538/540), and the test cannot pick a non-UTF-8 locale portably. |

## Survivors and the tests that now kill them

None of the survivors revealed a defect, so there is no HALLAZGO. Each new test uses its own synthetic CLI. That CLI matches the query term against the file content, and none of the tests checks whether a traceback is present.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M12 | docs/plans/reuse-ledger.md documents `python3 scripts/probe_vaults.py savia-vaults` and `node /absolute/path/to/dist/cli/search.js`. Both name the command without a directory. `subprocess` looks up such a name in the `PATH` of the `env` it receives, so the probe forwards the caller's executable path. The PR #23 test only passes the absolute `node` path, and that path works with an empty `PATH`. | M12: a bare Vaults command name is resolved through the caller PATH |
| M16 | The merged code rejects any top-level value that is not a list. `{}` is an object with no keys, so without the list check it passes the per-hit check as zero hits. The probe then queries all four times and prints a result. | M16: a JSON object without keys is not accepted as an empty hit list |
| M22 | `json.loads("")` raises, so a CLI that exits 0 without output stops the probe at the first query with no result printed. The test checks the exit code, the empty stdout and the single call. It does not check the error text. | M22: empty CLI output is not accepted as an empty hit list |
| M23 | `search` returns `sorted(...)` paths. The ledger says the probe "prints the observed hit paths". A CLI that returns hits in score order gets the same printed result as one that returns them in name order. The PR #23 mixed-scope CLI already returns name order. | M23: observed hit paths are printed sorted, whatever order the CLI returns |
| M24 | `sorted` over a generator keeps every hit, and the verdict compares lists exactly. A CLI that returns one file twice per scope fails the probe and the printed result shows both hits. With the set, it would pass. | M24: duplicate hits are kept and fail the probe |
| M25 | `nargs="+"` makes the Vaults command required, so argparse exits 2 with its usage line before anything runs. With `*`, the probe would try to run `search` as the executable. | M25: the probe refuses to run without a Vaults command |
| M26 | The probe searches for `readiness` (pinned by PR #23). The ledger records a real Vaults build that returned `first.md` and `second.md` for that query, so the synthetic projections must contain the term for a lexical search to return them. The PR #23 CLI lists every `.md` file whatever the query. | M26: both synthetic projections contain the query term of a lexical search |

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then `git show origin/agent/verification-20261129-cortex-probe-vaults-tests:tests/probe_vaults.test.ts > <dir>/tests/probe_vaults.test.ts`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed below to `scripts/probe_vaults.py`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.
4. Copy `tests/probe_vaults_mutation_survivors.test.ts` into `<dir>/tests/` and repeat step 3 for the after score.

The tests need Python 3 on `PATH`, Node.js and a writable temporary directory that allows executables (M12 installs its fake CLI there). They need no network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `scripts/probe_vaults.py` and its replacement. `\n` is a newline in the source.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `[*command, "search", "readiness",` | `[*command, "readiness",` |
| M02 | `"search", "readiness", "--path"` | `"search", "release", "--path"` |
| M03 | `str(directory), "--json"]` | `str(directory)]` |
| M04 | `"--path", str(directory),` | `"--path", directory.name,` |
| M05 | `"--path", str(directory),` | `"--path", directory,` |
| M06 | `check=True` | `check=False` |
| M07 | `capture_output=True` | `capture_output=False` |
| M08 | `text=True` | `text=False` |
| M09 | `env=environment,` | `env=None,` |
| M10 | `env=environment,` | `env={**os.environ, **environment},` |
| M11 | `"PATH": os.pathsep.join(os.get_exec_path()),\n` | (deleted) |
| M12 | `"PATH": os.pathsep.join(os.get_exec_path()),` | `"PATH": "",` |
| M13 | `"HOME": str(root),` | `"HOME": str(root / "home"),` |
| M14 | `"XDG_CACHE_HOME": str(root / "cache"),` | `"XDG_CACHE_HOME": str(root),` |
| M15 | `"SAVIA_SEARCH_CACHE": str(root / "search-cache"),` | `"SAVIA_SEARCH_CACHE": str(root / "cache"),` |
| M16 | `if not isinstance(hits, list) or any(` | `if any(` |
| M17 | `not isinstance(hit, dict) or not` | `not` |
| M18 | `not isinstance(hit.get("path"), str)` | `"path" not in hit` |
| M19 | ` or not isinstance(hit.get("path"), str) for` | ` for` |
| M20 | `if not isinstance(hits, list) or any(` | `if not isinstance(hits, list) or all(` |
| M21 | `if not isinstance(hits, list) or any(` | `if not isinstance(hits, list) and any(` |
| M22 | `hits = json.loads(output.stdout)` | `hits = json.loads(output.stdout or "[]")` |
| M23 | `return sorted(hit["path"] for hit in hits)` | `return [hit["path"] for hit in hits]` |
| M24 | `return sorted(hit["path"] for hit in hits)` | `return sorted({hit["path"] for hit in hits})` |
| M25 | `nargs="+"` | `nargs="*"` |
| M26 | `path.write_text("# Release readiness\n` | `path.write_text("# Release\n` |
| M27 | `        source.unlink()\n` | (deleted) |
| M28 | `source.unlink()` | `(second / "second.md").unlink()` |
| M29 | `before == [["first.md"], ["second.md"]] and ` | (deleted) |
| M30 | ` and after == [[], ["second.md"]]` | (deleted) |
| M31 | `after == [[], ["second.md"]]` | `after == [["first.md"], ["second.md"]]` |
| M32 | `else 1` | `else 0` |
| M33 | `["second.md"]] and after` | `["second.md"]] or after` |
| M34 | `tempfile.TemporaryDirectory(prefix="cortex-vaults-probe-") as temporary` | `contextlib.nullcontext(tempfile.mkdtemp(prefix="cortex-vaults-probe-")) as temporary`, plus `import contextlib` |
| M35 | `print(json.dumps(result))` | `print(result)` |
| M36 | `after = [... for scope in (first, second)]` | `after = [... for scope in (second, first)]` |

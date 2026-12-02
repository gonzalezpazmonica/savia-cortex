# Mutation audit of scripts/pr_plan.py

**Date:** 2026-11-29 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, Python 3.14.4, Git 2.53.0, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the PR gate. `scripts/pr_plan.py` (59 lines) is the preflight that `.github/workflows/pull-request.yml` runs with `--event` and that CONTRIBUTING.md asks contributors to run locally with `--body-file` and `--base`. The audit mutated the script by hand and ran `npm test` once per mutant. The suite was the union of the tests on main and the test files of the open test-only PRs #17 and #24. It used the same method as the store audit (PR #26, `docs/research/store-mutation-audit.md` on that branch). A short Python runner outside the repository applied each single-occurrence text replacement, ran the suite, recorded the failing test names and restored the file. No new tool or dependency was used. `scripts/` has no diff on this branch.

## Union under test

A detached worktree at the base commit received each PR's test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed.

| PR | Branch (`origin/agent/verification-20261129-cortex-…`) | SHA | Test file |
|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts |
| #17 | pr-plan-tests | `480aa69f796554fda614249fcea86039b49a3d91` | pr_plan.test.ts (`--body-file` path) |
| #24 | pr-plan-event-tests | `6d360452720a5dc488eca30277fee02c33ffbf01` | pr_plan_event.test.ts (`--event` path) |

The unmutated union passes 15 of 15 tests. With `tests/pr_plan_mutation_survivors.test.ts` added, it passes 31 of 31.

## Score

M11 is equivalent. M54 changes behavior only for an event without `pull_request`. That event shape is out of scope here, because the parallel chain cortex-pr-plan-event-shape fixes it in `scripts/pr_plan.py`. The score leaves both out of the denominator.

| Suite | Killed | Survived | Equivalent | Out of scope | Score (killed / in scope, non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|---|
| Union before this audit | 31 | 21 | 1 | 1 | 31/52 = 59.6 % | 31/54 = 57.4 % |
| Union + `tests/pr_plan_mutation_survivors.test.ts` | 52 | 0 | 1 | 1 | 52/52 = 100 % | 52/54 = 96.3 % |

On this branch alone (main tests plus the new file, without the PR tests), the new file kills all 21 survivors by itself. The mutants were rerun against the branch, and each survivor failed only the new test named in its row.

## Mutants

Every mutant replaces one exact fragment that occurs once in `scripts/pr_plan.py`. A mutant counts as killed when `npm test` exits non-zero. The appendix lists the exact replacements.

| ID | Area | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | git() | output not stripped | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds (+5) |
| M02 | arguments | `--event`/`--body-file` group not required | **survived** → killed | pr_plan_mutation_survivors.test.ts: M02: running without --event or --body-file is an argparse usage error |
| M03 | arguments | `--event` and `--body-file` not mutually exclusive | killed | pr_plan_event.test.ts: --event and --body-file are mutually exclusive |
| M04 | arguments | `--body-file` without `--base` not rejected | **survived** → killed | pr_plan_mutation_survivors.test.ts: M04, M05: --body-file without --base is a usage error (exit 2), not a traceback |
| M05 | arguments | missing `--base` exits 1 (ValueError) instead of usage error 2 | **survived** → killed | pr_plan_mutation_survivors.test.ts: M04, M05: --body-file without --base is a usage error (exit 2), not a traceback |
| M06 | clean worktree | clean-worktree check removed | killed | pr_plan.test.ts: local preflight refuses a dirty worktree |
| M07 | clean worktree | only untracked files count as dirty | **survived** → killed | pr_plan_mutation_survivors.test.ts: M07, M09: modified and staged tracked files make the local worktree dirty |
| M08 | clean worktree | untracked files ignored | killed | pr_plan.test.ts: local preflight refuses a dirty worktree |
| M09 | clean worktree | staged changes ignored | **survived** → killed | pr_plan_mutation_survivors.test.ts: M07, M09: modified and staged tracked files make the local worktree dirty |
| M10 | base...head range | `rev-parse` without `--verify` | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds (+5) |
| M11 | base...head range | `rev-parse` without `--end-of-options` | **equivalent** | — (see below) |
| M12 | base...head range | local head replaced by the base (empty range) | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not (+1) |
| M13 | merge-tree | merge-tree check removed | **survived** → killed | pr_plan_mutation_survivors.test.ts: M13, M14: a base that conflicts with HEAD fails git merge-tree |
| M14 | merge-tree | merge-tree of head with itself | **survived** → killed | pr_plan_mutation_survivors.test.ts: M13, M14: a base that conflicts with HEAD fails git merge-tree |
| M15 | base...head range | two-dot span for every diff | killed | pr_plan.test.ts: whitespace errors in the diff fail git diff --check |
| M16 | base...head range | two-dot span for the changed-file list only | **survived** → killed | pr_plan_mutation_survivors.test.ts: M16: changed files come from base...head, so base-only runtime changes are ignored |
| M17 | diff --check | `git diff --check` removed | killed | pr_plan.test.ts: whitespace errors in the diff fail git diff --check |
| M18 | code vs tests/docs | changed list without `-z` (quoted paths) | **survived** → killed | pr_plan_mutation_survivors.test.ts: M18: a runtime path with non-ASCII characters still needs CHANGELOG.md |
| M19 | code vs tests/docs | `docs/specs/` not a release path | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not |
| M20 | code vs tests/docs | `docs/contracts/` not a release path | **survived** → killed | pr_plan_mutation_survivors.test.ts: M20, M21: contract and release changes need CHANGELOG.md |
| M21 | code vs tests/docs | `docs/releases/` not a release path | **survived** → killed | pr_plan_mutation_survivors.test.ts: M20, M21: contract and release changes need CHANGELOG.md |
| M22 | code vs tests/docs | `src/` not a release path | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not (+1) |
| M23 | code vs tests/docs | release prefix matched anywhere in the path | **survived** → killed | pr_plan_mutation_survivors.test.ts: M23: release paths are prefixes of the repository path, not substrings |
| M24 | code vs tests/docs | `any()` → `all()` over changed paths | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not (+1) |
| M25 | CHANGELOG | changelog requirement removed | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not (+1) |
| M26 | CHANGELOG | changelog never satisfies the requirement | killed | pr_plan.test.ts: runtime and spec changes need CHANGELOG.md, test-only changes do not |
| M27 | CHANGELOG | any `*/CHANGELOG.md` satisfies the requirement | **survived** → killed | pr_plan_mutation_survivors.test.ts: M27: only the root CHANGELOG.md satisfies the changelog requirement |
| M28 | body | body not stripped before the heading check | **survived** → killed | pr_plan_mutation_survivors.test.ts: M28: surrounding blank lines and spaces in the description are ignored |
| M29 | body | empty-body guard removed | killed | pr_plan_event.test.ts: a null event body fails on the heading check, not with a TypeError |
| M30 | body | first heading matched as prefix | **survived** → killed | pr_plan_mutation_survivors.test.ts: M30: the first line must equal the plain-language heading, not just start with it |
| M31 | body | section split without `re.MULTILINE` | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds (+5) |
| M32 | body | summary heading kept in the split text | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds (+4) |
| M33 | body | word lower bound 100 → 101 | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds |
| M34 | body | word upper bound 400 → 399 | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds |
| M35 | body | words split on single spaces only | **survived** → killed | pr_plan_mutation_survivors.test.ts: M35: summary words are counted across line breaks |
| M36 | body | Verificación not required | killed | pr_plan.test.ts: Verificación and Riesgos y reversión must both be present and nonempty |
| M37 | body | Riesgos y reversión not required | killed | pr_plan.test.ts: Verificación and Riesgos y reversión must both be present and nonempty |
| M38 | body | section heading matched as prefix | **survived** → killed | pr_plan_mutation_survivors.test.ts: M38: a heading that only starts with Verificación does not count |
| M39 | body | empty section accepted | killed | pr_plan.test.ts: Verificación and Riesgos y reversión must both be present and nonempty |
| M40 | body | summary block searched for required sections | **survived** → killed | pr_plan_mutation_survivors.test.ts: M40: the summary block cannot stand in for a required section |
| M41 | validate_repo | `validate_repo.py` not run | **survived** → killed | pr_plan_mutation_survivors.test.ts: M41, M42: a failing scripts/validate_repo.py fails the preflight |
| M42 | validate_repo | `validate_repo.py` failure ignored | **survived** → killed | pr_plan_mutation_survivors.test.ts: M41, M42: a failing scripts/validate_repo.py fails the preflight |
| M43 | validate_repo | `validate_repo.py` run with `python3` from PATH | **survived** → killed | pr_plan_mutation_survivors.test.ts: M43: scripts/validate_repo.py runs with the interpreter running the preflight |
| M44 | exit codes and messages | success message changed | killed | pr_plan.test.ts: a well-formed description passes at both word-count bounds (+3) |
| M45 | exit codes and messages | failure prefix changed | killed | pr_plan.test.ts: the description must start with the plain-language heading (+8) |
| M46 | exit codes and messages | ValueError not caught | killed | pr_plan.test.ts: the description must start with the plain-language heading (+7) |
| M47 | exit codes and messages | OSError not caught | killed | pr_plan_event.test.ts: an unreadable or invalid event file fails in a controlled way |
| M48 | exit codes and messages | CalledProcessError not caught | killed | pr_plan.test.ts: whitespace errors in the diff fail git diff --check |
| M49 | exit codes and messages | failure exits 0 | killed | pr_plan.test.ts: the description must start with the plain-language heading (+8) |
| M50 | event | null event body not coerced to `""` | killed | pr_plan_event.test.ts: a null event body fails on the heading check, not with a TypeError |
| M51 | event | event base and head swapped | killed | pr_plan_event.test.ts: the checked range comes from the event SHAs, not from HEAD |
| M52 | event | event path also requires a clean worktree | killed | pr_plan_event.test.ts: an event with real base/head SHAs and a valid body passes even on a dirty worktree |
| M53 | event | event head replaced by local HEAD | killed | pr_plan_event.test.ts: the checked range comes from the event SHAs, not from HEAD |
| M54 | event | missing `pull_request` key tolerated | **survived**, out of scope | — cubierto por cortex-pr-plan-event-shape |

## Equivalent and out-of-scope mutants

- **M11** (drop `--end-of-options` from `git rev-parse --verify`). With `--verify`, Git 2.38+ treats a single option-shaped argument as a missing revision. It rejects `--all`, `--branches`, `--git-dir`, `--show-toplevel`, `--local-env-vars` and similar arguments with or without `--end-of-options`. It never prints their output as a base. Both variants raise `CalledProcessError` on the same `rev-parse` call, and the preflight exits 1 with `PR preflight failed:`. The only observable difference found is the exit status that the message quotes for `-q`/`--quiet` (1 instead of 128). No contract defines that status, so the mutant is treated as equivalent.
- **M54** (`["pull_request"]` → `.get("pull_request", {})`). The mutant differs only for an event file without a `pull_request` object, and then fails with a `KeyError` on `base` instead of on `pull_request`. Validating the event shape belongs to the parallel chain cortex-pr-plan-event-shape, which changes this code path. This audit adds no test for invalid event shapes.

## Survivors and the tests that now kill them

The merged code, CONTRIBUTING.md or the PR template fixes the correct behavior of every in-scope survivor without ambiguity, so none needed a DECISION. None revealed a defect, so there is no HALLAZGO.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M02 | `add_mutually_exclusive_group(required=True)`: one source is mandatory, and argparse reports it as a usage error. | M02: running without --event or --body-file is an argparse usage error |
| M04, M05 | `parser.error("--body-file requires --base")`: local preflight needs a base (CONTRIBUTING.md passes `--base`), and a usage error exits 2 without a traceback. | M04, M05: --body-file without --base is a usage error (exit 2), not a traceback |
| M07, M09 | `git status --porcelain` reports modified and staged tracked files. CONTRIBUTING.md asks for "a clean tree". PR #17 covers only an untracked file. | M07, M09: modified and staged tracked files make the local worktree dirty |
| M13, M14 | `git merge-tree --write-tree base head` fails on conflicts. CONTRIBUTING.md requires Git 2.38+ for this command. | M13, M14: a base that conflicts with HEAD fails git merge-tree |
| M16 | The span is `base...head`, so only changes since the merge base count. GitHub's `pull_request.base.sha` is the tip of the target branch and may have moved on. | M16: changed files come from base...head, so base-only runtime changes are ignored |
| M18 | `--name-only -z` gives raw paths. Without `-z`, Git quotes non-ASCII paths (`"src/a\303\261o.ts"`), and the prefix check misses them. CONTRIBUTING.md requires a changelog for every runtime change. | M18: a runtime path with non-ASCII characters still needs CHANGELOG.md |
| M20, M21 | `release_paths` lists `docs/contracts/` and `docs/releases/`. CONTRIBUTING.md: "Update the changelog for changes to specs, contracts, release scope or runtime code." | M20, M21: contract and release changes need CHANGELOG.md |
| M23 | `path.startswith(release_paths)`: only repository-root prefixes count, so `tests/src/…` is not runtime code. | M23: release paths are prefixes of the repository path, not substrings |
| M27 | `"CHANGELOG.md" not in changed` matches the root file only. That file is the one `validate_repo.py` requires. | M27: only the root CHANGELOG.md satisfies the changelog requirement |
| M28 | `body.strip()` comes before the heading check, so surrounding blank lines are tolerated. | M28: surrounding blank lines and spaces in the description are ignored |
| M30 | `lines[0] != SUMMARY` is an exact match with the template's first heading. | M30: the first line must equal the plain-language heading, not just start with it |
| M35 | `str.split()` counts words across any whitespace. CONTRIBUTING.md asks for 100–400 words, not for one line. | M35: summary words are counted across line breaks |
| M38 | `section.startswith(heading + "\n")`: the heading must be exactly the template's `## Verificación`. | M38: a heading that only starts with Verificación does not count |
| M40 | `sections[1:]`: only `## ` sections after the summary count. The summary block is not a section. | M40: the summary block cannot stand in for a required section |
| M41, M42 | `subprocess.run([...validate_repo.py], check=True)`. CONTRIBUTING.md: "The checks cover … tracked artifacts." | M41, M42: a failing scripts/validate_repo.py fails the preflight |
| M43 | `sys.executable` runs the validator with the interpreter that runs the preflight (CONTRIBUTING.md: Python 3.9+), not with whatever `python3` comes first on PATH. A fake `python3` on PATH proves it. | M43: scripts/validate_repo.py runs with the interpreter running the preflight |

The new tests do not repeat what PRs #17 and #24 already pin: untracked files, `docs/specs/` and `src/`, word-count bounds, empty sections, `diff --check`, the event range and event-file errors.

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then copy each PR test file with `git show origin/<branch>:tests/<file> > <dir>/tests/<file>`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed below to `scripts/pr_plan.py`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.

The tests build throwaway Git repositories under the system temporary directory, with `GIT_CONFIG_GLOBAL=/dev/null`. They need no network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `scripts/pr_plan.py` with whitespace collapsed, and its replacement.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `text=True).strip()` | `text=True)` |
| M02 | `add_mutually_exclusive_group(required=True)` | `add_mutually_exclusive_group(required=False)` |
| M03 | `source = parser.add_mutually_exclusive_group(required=True)` | `source = parser` |
| M04 | `if not args.base: parser.error("--body-file requires --base")` | (deleted) |
| M05 | `parser.error("--body-file requires --base")` | `raise ValueError("--body-file requires --base")` |
| M06 | `if git("status", "--porcelain"): raise ValueError("Local preflight requires a clean worktree")` | (deleted) |
| M07 | `git("status", "--porcelain")` | `git("ls-files", "--others", "--exclude-standard")` |
| M08 | `git("status", "--porcelain")` | `git("status", "--porcelain", "--untracked-files=no")` |
| M09 | `git("status", "--porcelain")` | `git("diff", "--name-only") or git("ls-files", "--others", "--exclude-standard")` |
| M10 | `"rev-parse", "--verify", "--end-of-options", args.base` | `"rev-parse", "--end-of-options", args.base` |
| M11 | `"rev-parse", "--verify", "--end-of-options", args.base` | `"rev-parse", "--verify", args.base` |
| M12 | `git("rev-parse", "HEAD")` | `git("rev-parse", "--verify", "--end-of-options", args.base)` |
| M13 | `git("merge-tree", "--write-tree", base, head)` | (deleted) |
| M14 | `git("merge-tree", "--write-tree", base, head)` | `git("merge-tree", "--write-tree", head, head)` |
| M15 | `span = f"{base}...{head}"` | `span = f"{base}..{head}"` |
| M16 | `git("diff", "--name-only", "-z", span)` | `git("diff", "--name-only", "-z", f"{base}..{head}")` |
| M17 | `git("diff", "--check", span)` | (deleted) |
| M18 | `git("diff", "--name-only", "-z", span).split("\0")` | `git("diff", "--name-only", span).split("\n")` |
| M19 | `("docs/specs/", "docs/contracts/"` | `("docs/contracts/"` |
| M20 | `"docs/contracts/", "docs/releases/"` | `"docs/releases/"` |
| M21 | `"docs/releases/", "src/")` | `"src/")` |
| M22 | `"docs/releases/", "src/")` | `"docs/releases/")` |
| M23 | `path.startswith(release_paths) for path in changed` | `any(prefix in path for prefix in release_paths) for path in changed` |
| M24 | `if any(path.startswith(release_paths)` | `if all(path.startswith(release_paths)` |
| M25 | `and "CHANGELOG.md" not in changed` | `and False` |
| M26 | `and "CHANGELOG.md" not in changed` | `and True` |
| M27 | `and "CHANGELOG.md" not in changed` | `and not any(p.endswith("CHANGELOG.md") for p in changed)` |
| M28 | `lines = body.strip().splitlines()` | `lines = body.splitlines()` |
| M29 | `if not lines or lines[0] != SUMMARY` | `if lines[0] != SUMMARY` |
| M30 | `lines[0] != SUMMARY` | `not lines[0].startswith(SUMMARY)` |
| M31 | `"\n".join(lines[1:]), flags=re.MULTILINE)` | `"\n".join(lines[1:]))` |
| M32 | `"\n".join(lines[1:])` | `"\n".join(lines)` |
| M33 | `if not 100 <= len` | `if not 101 <= len` |
| M34 | `<= 400:` | `<= 399:` |
| M35 | `len(sections[0].split())` | `len(sections[0].split(" "))` |
| M36 | `("Verificación", "Riesgos y reversión")` | `("Riesgos y reversión",)` |
| M37 | `("Verificación", "Riesgos y reversión")` | `("Verificación",)` |
| M38 | `section.startswith(heading + "\n")` | `section.startswith(heading)` |
| M39 | `and section[len(heading):].strip()` | (deleted) |
| M40 | `for section in sections[1:])` | `for section in sections)` |
| M41 | `subprocess.run([sys.executable, "scripts/validate_repo.py"], check=True)` | (deleted) |
| M42 | `"scripts/validate_repo.py"], check=True)` | `"scripts/validate_repo.py"], check=False)` |
| M43 | `[sys.executable, "scripts/validate_repo.py"]` | `["python3", "scripts/validate_repo.py"]` |
| M44 | `print("Cortex PR preflight passed")` | `print("Cortex PR preflight ok")` |
| M45 | `sys.exit(f"PR preflight failed: {exc}")` | `sys.exit(f"preflight failed: {exc}")` |
| M46 | `except (ValueError, OSError,` | `except (OSError,` |
| M47 | `(ValueError, OSError, subprocess` | `(ValueError, subprocess` |
| M48 | `OSError, subprocess.CalledProcessError)` | `OSError)` |
| M49 | `sys.exit(f"PR preflight failed: {exc}")` | `print(f"PR preflight failed: {exc}", file=sys.stderr)` |
| M50 | `pr["body"] or ""` | `pr["body"]` |
| M51 | `pr["base"]["sha"], pr["head"]["sha"]` | `pr["head"]["sha"], pr["base"]["sha"]` |
| M52 | `base, head, body = pr["base"]["sha"]` | `if git("status", "--porcelain"): raise ValueError("Local preflight requires a clean worktree") base, head, body = pr["base"]["sha"]` |
| M53 | `pr["head"]["sha"], pr["body"]` | `git("rev-parse", "HEAD"), pr["body"]` |
| M54 | `["pull_request"]` | `.get("pull_request", {})` |

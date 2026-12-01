# Mutation audit of scripts/validate_repo.py

**Date:** 2026-11-29 · **Base commit:** `cd3cfbadf7138dc7ef723f52cba351ebc4ed1620` (origin/main) · **Runtime:** Node.js 22.23.3, Python 3, `npm ci --ignore-scripts`, Linux x86-64.

This audit measures how well the tests pin the behavior of the structural validator that CI runs on every push (`python3 scripts/validate_repo.py`, 68 lines). It mutated the script by hand and ran `npm test` once per mutant. The method and format follow the store.ts audit of PR #26. The runner was a short Python script that applies each single-occurrence text replacement, runs the suite, records the failing test names and restores the file. It stayed outside the repository. `scripts/` has no diff on this branch.

## Union under test

A detached worktree at the base commit received the PR #21 test file through `git show origin/<branch>:tests/<file>`. Nothing in that worktree was committed or pushed. The tests on main do not invoke the validator, so every kill below comes from the PR #21 file or the new file.

| PR | Branch | SHA | Test file |
|---|---|---|---|
| main | — | `cd3cfba` | reference.test.ts, mcp.test.ts |
| #21 | `origin/agent/verification-20261129-cortex-validate-repo-tests` | `86b46c03df6fff1e34c73573cd03ae6b1f8c2aa2` | validate_repo.test.ts |

The unmutated union passes 13 of 13 tests. With `tests/validate_repo_mutation_survivors.test.ts` added it passes 26 of 26.

## Score

| Suite | Killed | Survived | Equivalent | Score (killed / non-equivalent) | Raw (killed / all) |
|---|---|---|---|---|---|
| Union before this audit | 24 | 14 | 0 | 24/38 = 63.2 % | 24/38 = 63.2 % |
| Union + `tests/validate_repo_mutation_survivors.test.ts` | 37 | 1 | 0 | 37/38 = 97.4 % | 37/38 = 97.4 % |

The one remaining survivor, M14, is left open as a DECISION (see below). On this branch alone (main tests plus the new file, without PR #21), the new file kills all 13 other survivors by itself. Each of those mutants was rerun against the branch, and each failed exactly the one new test that names it.

## Mutants

Every mutant replaces one exact fragment that occurs once in `scripts/validate_repo.py`. A mutant counts as killed when `npm test` exits non-zero. The validator is run by the tests in a throwaway git repository, so a mutant that makes Python print a traceback is also killed, by the `stderr` assertion.

| ID | Check | Mutation | Result | Killed by (file: first failing test, +others) |
|---|---|---|---|---|
| M01 | schemas JSON | top-level check accepts lists too | killed | validate_repo.test.ts: schemas must be valid JSON objects |
| M02 | schemas JSON | top-level check only rejects lists | **survived** → killed | validate_repo_mutation_survivors.test.ts: M02: scalar and null top-level schema values are rejected, not only arrays |
| M03 | schemas JSON | UnicodeError not caught for schemas | **survived** → killed | validate_repo_mutation_survivors.test.ts: M03: an undecodable schema is reported as an error, not a traceback |
| M04 | schemas JSON | JSONDecodeError not caught for schemas | killed | validate_repo.test.ts: schemas must be valid JSON objects |
| M05 | required files | CONTRIBUTING.md no longer required | **survived** → killed | validate_repo_mutation_survivors.test.ts: M05: every one of the five required files is required |
| M06 | required files | presence checked on disk, not in git ls-files | **survived** → killed | validate_repo_mutation_survivors.test.ts: M06: a required file present on disk but not tracked by git is missing |
| M07 | ls-files | empty entry kept in tracked set | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases (+9) |
| M08 | credentials | private key header requires an algorithm word | **survived** → killed | validate_repo_mutation_survivors.test.ts: M08: an unlabelled PKCS#8 private key header is a credential signature |
| M09 | credentials | gh token prefixes reduced to ghp_/gho_/ghu_ | **survived** → killed | validate_repo_mutation_survivors.test.ts: M09: every GitHub token prefix ghp/gho/ghu/ghs/ghr is a credential signature |
| M10 | credentials | gh token minimum length 30 -> 31 | **survived** → killed | validate_repo_mutation_survivors.test.ts: M10: a GitHub token with exactly 30 characters after the prefix is a credential signature |
| M11 | credentials | gh token minimum length 30 -> 29 | killed | validate_repo.test.ts: synthetic credential signatures are rejected |
| M12 | credentials | github_pat_ minimum length 40 -> 41 | **survived** → killed | validate_repo_mutation_survivors.test.ts: M12: a fine-grained github_pat_ token needs at least 40 characters after the prefix |
| M13 | credentials | AKIA key length 16 -> 17 | killed | validate_repo.test.ts: synthetic credential signatures are rejected |
| M14 | credentials | leading word boundary removed | **survived** (DECISION) | — |
| M15 | credentials | search -> match (only at start of file) | killed | validate_repo.test.ts: synthetic credential signatures are rejected |
| M16 | symlinks | continue after symlink error removed | **survived** → killed | validate_repo_mutation_survivors.test.ts: M16: a dangling tracked symlink gives only the symlink error |
| M17 | .env | exemption compares full path instead of file name | killed | validate_repo.test.ts: environment files and private directories are rejected, .env.example is not |
| M18 | .env | only an exact .env is rejected | killed | validate_repo.test.ts: environment files and private directories are rejected, .env.example is not |
| M19 | .env | .env.example exemption removed | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases (+1) |
| M20 | private parts | 'data' dropped from private parts | killed | validate_repo.test.ts: environment files and private directories are rejected, .env.example is not |
| M21 | private parts | only the top-level directory is checked | killed | validate_repo.test.ts: environment files and private directories are rejected, .env.example is not |
| M22 | private parts | file name excluded from private parts | **survived** → killed | validate_repo_mutation_survivors.test.ts: M22: a file whose own name is a private part is rejected |
| M23 | NUL | NUL check removed | killed | validate_repo.test.ts: NUL bytes and undecodable files are rejected |
| M24 | python | compile() removed | killed | validate_repo.test.ts: Python files must compile |
| M25 | links | scheme check removed | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases |
| M26 | links | empty-path (anchor) skip removed | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases |
| M27 | links | percent-decoding removed | **survived** → killed | validate_repo_mutation_survivors.test.ts: M27: percent-encoded local links are decoded before resolution |
| M28 | links escape | escape check removed | killed | validate_repo.test.ts: markdown local links must resolve inside the repository |
| M29 | links escape | continue after escape error removed | killed | validate_repo.test.ts: markdown local links must resolve inside the repository |
| M30 | links dir | directory prefix without separator | **survived** → killed | validate_repo_mutation_survivors.test.ts: M30: a link only matches a tracked directory at a path separator |
| M31 | links dir | tracked-directory links rejected | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases |
| M32 | 500 lines | threshold > 500 -> >= 500 | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases |
| M33 | 500 lines | threshold > 500 -> > 501 | killed | validate_repo.test.ts: markdown files may not exceed 500 lines |
| M34 | 500 lines | lines counted as newline characters | **survived** → killed | validate_repo_mutation_survivors.test.ts: M34: 501 lines without a trailing newline exceed the 500-line limit |
| M35 | output | exit code 1 -> 0 | killed | validate_repo.test.ts: a missing required file is reported (+8) |
| M36 | output | errors printed to stderr | killed | validate_repo.test.ts: a missing required file is reported (+8) |
| M37 | output | failure header changed | killed | validate_repo.test.ts: a missing required file is reported (+7) |
| M38 | output | success message changed | killed | validate_repo.test.ts: a minimal compliant repository passes, including the permitted edge cases |

## Equivalent mutants

None. Mutants whose only effect would be the order of the error lines (dropping `sorted()` from the `schemas/` glob or from the tracked-file loop) were not included: their outcome depends on the file system or on Python's per-process string hashing, so the suite would kill them only some of the time.

## Survivors and the tests that now kill them

None of the survivors revealed a defect, so there is no HALLAZGO. All synthetic secrets in the new test are assembled at run time by concatenation, so the test file itself never carries a matching signature and the validator stays green on it.

| ID | Why the behavior is fixed | New test |
|---|---|---|
| M02 | The error text says the top-level value "must be an object" and the code tests `isinstance(value, dict)`. Numbers, strings and `null` are not objects either. | M02: scalar and null top-level schema values are rejected, not only arrays |
| M03 | The schema loop catches `UnicodeError` explicitly, so an undecodable schema is reported as a validation error and the run still lists every other error. Without it, Python exits with a traceback. | M03: an undecodable schema is reported as an error, not a traceback |
| M05 | `required` lists five files. The PR #21 test only omits `LICENSE`. | M05: every one of the five required files is required |
| M06 | Presence is checked against `git ls-files`, so a required file that exists locally but is ignored or untracked does not satisfy the check (CI checks out only tracked files). | M06: a required file present on disk but not tracked by git is missing |
| M08 | The algorithm word in the private-key header is optional (`(?:[A-Z0-9 ]+ )?`), so the PKCS#8 header without one matches. | M08: an unlabelled PKCS#8 private key header is a credential signature |
| M09 | The character class `[pousr]` names five GitHub token prefixes. The PR #21 test only uses `ghp_`. | M09: every GitHub token prefix ghp/gho/ghu/ghs/ghr is a credential signature |
| M10 | The quantifier is `{30,}`. The PR #21 test covers 29 (rejected) and 36 (matched), not the boundary 30. | M10: a GitHub token with exactly 30 characters after the prefix is a credential signature |
| M12 | `github_pat_[A-Za-z0-9_]{40,}` was not exercised at all. The test checks 40 (matched) and 39 (not matched). | M12: a fine-grained github_pat_ token needs at least 40 characters after the prefix |
| M16 | After the symlink error the loop does `continue`, so the target is never read. Without it, a dangling link adds a second error, `validation failed (FileNotFoundError)`. | M16: a dangling tracked symlink gives only the symlink error |
| M22 | The private check intersects every part of the relative path, including the file name, with `{secrets, private, vaults, data}`. | M22: a file whose own name is a private part is rejected |
| M27 | Link paths are percent-decoded with `unquote` before resolution. The link regex stops at whitespace, so an encoded `%20` is the only way to link a file whose name has a space. | M27: percent-encoded local links are decoded before resolution |
| M30 | A link resolves to a directory only when a tracked path starts with `key + "/"`. Without the separator, a link to `doc` would be satisfied by `docs/guide.md`. | M30: a link only matches a tracked directory at a path separator |
| M34 | The limit counts `text.splitlines()`. A last line without a trailing newline is a line. | M34: 501 lines without a trailing newline exceed the 500-line limit |

## DECISION: M14, leading word boundary of the token signatures

M14 removes the `\b` before the token group. Then a token embedded after a word character (for example `x` directly followed by a `ghp_` token) is flagged, while the merged code ignores it. A test that kills M14 would pin that an embedded token is *not* reported, which is a deliberate false negative of a credential scanner. Neither CONTRIBUTING.md nor any spec or contract says whether that case should be flagged. The boundary may exist to avoid false positives on identifiers, or a scanner may prefer to flag. This audit leaves M14 as a survivor and adds no test for it. The same question covers the trailing `\b` (an `AKIA` key followed by more alphanumerics), which was not mutated separately.

## Reproduction

1. `git worktree add --detach <dir> origin/main`, then `git show origin/agent/verification-20261129-cortex-validate-repo-tests:tests/validate_repo.test.ts > <dir>/tests/validate_repo.test.ts`.
2. Run `npm ci --ignore-scripts` in `<dir>`.
3. For each mutant, apply the replacement listed below to `scripts/validate_repo.py`, run `npm test`, note the exit code and the `not ok` lines, then restore the file.
4. Copy `tests/validate_repo_mutation_survivors.test.ts` into `<dir>/tests/` and repeat step 3 for the after score.

The tests need git, Python 3 and a writable temporary directory. They need no network, model or new dependency.

## Appendix: exact replacements

Each row gives the fragment of `scripts/validate_repo.py` with whitespace collapsed, and its replacement.

| ID | Original fragment | Replacement |
|---|---|---|
| M01 | `if not isinstance(value, dict):` | `if not isinstance(value, (dict, list)):` |
| M02 | `if not isinstance(value, dict):` | `if isinstance(value, list):` |
| M03 | `except (OSError, UnicodeError, json.JSONDecodeError) as exc:` | `except (OSError, json.JSONDecodeError) as exc:` |
| M04 | `except (OSError, UnicodeError, json.JSONDecodeError) as exc:` | `except (OSError, UnicodeError) as exc:` |
| M05 | `, "CONTRIBUTING.md"}` | `}` |
| M06 | `sorted(required - tracked)` | `sorted(n for n in required if not (root / n).exists())` |
| M07 | `).split("\0")) - {""}` | `).split("\0"))` |
| M08 | `-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE` | `-----BEGIN (?:[A-Z0-9 ]+ )PRIVATE` |
| M09 | `gh[pousr]_` | `gh[pou]_` |
| M10 | `[A-Za-z0-9]{30,}` | `[A-Za-z0-9]{31,}` |
| M11 | `[A-Za-z0-9]{30,}` | `[A-Za-z0-9]{29,}` |
| M12 | `github_pat_[A-Za-z0-9_]{40,}` | `github_pat_[A-Za-z0-9_]{41,}` |
| M13 | `AKIA[A-Z0-9]{16}` | `AKIA[A-Z0-9]{17}` |
| M14 | `r"\|\b(?:gh` | `r"\|(?:gh` |
| M15 | `if secret.search(text):` | `if secret.match(text):` |
| M16 | `unsupported") continue` | `unsupported")` |
| M17 | `path.name != ".env.example"` | `rel != ".env.example"` |
| M18 | `path.name.startswith(".env")` | `path.name == ".env"` |
| M19 | `and path.name != ".env.example"` | (deleted) |
| M20 | `"vaults", "data"}` | `"vaults"}` |
| M21 | `set(path.relative_to(root).parts)` | `set(path.relative_to(root).parts[:1])` |
| M22 | `set(path.relative_to(root).parts)` | `set(path.relative_to(root).parent.parts)` |
| M23 | `if "\x00" in text:` | `if False:` |
| M24 | `compile(text, rel, "exec")` | `pass` |
| M25 | `if url.scheme or url.netloc or not url.path:` | `if url.netloc or not url.path:` |
| M26 | `if url.scheme or url.netloc or not url.path:` | `if url.scheme or url.netloc:` |
| M27 | `unquote(url.path)` | `url.path` |
| M28 | `if not target.is_relative_to(root):` | `if False:` |
| M29 | `escapes the repository") continue` | `escapes the repository")` |
| M30 | `p.startswith(key + "/")` | `p.startswith(key)` |
| M31 | `and not any(p.startswith(key + "/") for p in tracked)` | (deleted) |
| M32 | `len(text.splitlines()) > 500` | `len(text.splitlines()) >= 500` |
| M33 | `len(text.splitlines()) > 500` | `len(text.splitlines()) > 501` |
| M34 | `len(text.splitlines())` | `text.count("\n")` |
| M35 | `sys.exit(1)` | `sys.exit(0)` |
| M36 | `print("\n".join(f"- {error}" for error in errors))` | `print("\n".join(f"- {error}" for error in errors), file=sys.stderr)` |
| M37 | `print("Repository validation failed:")` | `print("Repository validation failed")` |
| M38 | `print("Repository structure, links,` | `print("Repository structure and links,` |

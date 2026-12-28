# Contributing

## Change process

1. Link implementation to an approved spec and its acceptance criteria. For a proposal or documentation fix, explain the problem and how a reviewer can verify the change.
2. Keep pull requests focused and describe behavior, evidence, risks and rollback.
3. Do not claim a gate passed without recorded, reproducible evidence.
4. Do not introduce provider credentials, personal data, private research notes or production data.
5. Do not add provider, runtime or container dependencies without a reviewed decision record and license review.
6. Changes to policy, evaluator, authorization or promotion require explicit human review; CI cannot approve or merge them.

## Running tests

`npm test` runs the whole suite. It keeps the withdrawal key and its records in a temporary directory of its own and removes it at the end.
To run one file: `node --experimental-strip-types --import=./tests/support/state_dir.ts --test tests/store_input_bounds.test.ts`.
Without that `--import`, a test that would use your real state directory fails and names the missing variable, `CORTEX_STATE_DIR`.
To look at the state afterwards, set `CORTEX_STATE_DIR` to a directory of yours under the temporary directory. It is not removed.
Always pass `--test`: a test file started with `node` alone does not have this protection.

## Pull requests

Open a pull request against the repository's default branch. Use the [pull request template](.github/PULL_REQUEST_TEMPLATE.md). Explain the outcome, reason, limits and how to review it in 100–400 words. Update the changelog for changes to specs, contracts, release scope or runtime code.

Run the same preflight locally from the proposed revision with a clean tree:

```sh
git fetch origin
git remote set-head origin --auto
python3 scripts/pr_plan.py --base origin/HEAD --body-file /tmp/pr-body.md
```

Save your proposed description to `/tmp/pr-body.md` before running the command. For a PR targeting a different branch, pass that branch as `--base`. Use Python 3.9+ and Git 2.38+ for local preflight. The checks cover the diff, changelog, description and tracked artifacts. A second workflow checks the merged branch. Add deterministic runtime checks when the first runnable slice is introduced.

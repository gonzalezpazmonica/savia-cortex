# Contributing

## Change process

1. Link each change to an approved spec and acceptance criteria.
2. Keep pull requests focused and describe behavior, evidence, risks and rollback.
3. Do not claim a gate passed without recorded, reproducible evidence.
4. Do not introduce provider credentials, personal data, private research notes or production data.
5. Do not add provider, runtime or container dependencies without a reviewed decision record and license review.
6. Changes to policy, evaluator, authorization or promotion require explicit human review; CI cannot approve or merge them.

## Pull requests

All changes enter through pull requests. Start the description with `## Qué hace este PR (en lenguaje no técnico)`. Explain the outcome, reason, limits and how to review it in 100–400 words. Include `## Verificación` and `## Riesgos y reversión`. Update the changelog for changes to specs, contracts, release scope or runtime code.

Run the same preflight locally from the proposed revision with a clean tree:

```sh
python3 scripts/pr_plan.py --base origin/agent/bootstrap-20261128 --body-file /tmp/pr-body.md
```

Use the current PR target if it changes. The preflight checks the diff, changelog, description and tracked artifacts. A second workflow checks the merged branch. Add deterministic runtime checks when the first runnable slice is introduced.

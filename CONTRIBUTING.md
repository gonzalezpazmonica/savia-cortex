# Contributing

## Change process

1. Link each change to an approved spec and acceptance criteria.
2. Keep pull requests focused and describe behavior, evidence, risks and rollback.
3. Do not claim a gate passed without recorded, reproducible evidence.
4. Do not introduce provider credentials, personal data, private research notes or production data.
5. Do not add provider, runtime or container dependencies without a reviewed decision record and license review.
6. Changes to policy, evaluator, authorization or promotion require explicit human review; CI cannot approve or merge them.

## Pull requests

All changes enter through pull requests. The required workflow checks repository structure and JSON validity. As implementation begins, add deterministic tests for each contract and make them required checks before the associated slice is considered complete.

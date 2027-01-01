# Ask before applying a saved rule

A note can say where it holds and what it may be used for, and a program can ask about it by identifier before applying it. The data here is made up, and `~/cortex-demo` is that of [the local guide](local-claude-code.md). The rules are in [SC-036](../specs/SC-036-conditions-of-use.md).

## 1. Save the rule with its scope

```sh
npm run cortex -- observe ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <<'JSON'
{"idempotency_key": "rule-a", "source_ref": "invented:spec-a", "observed_at": "2026-12-20T10:00:00Z",
 "text": "Origin A, format v1: capitals, hyphens and spaces do not matter, and zeros count",
 "scope": {"origin": "A", "format": "v1"}}
JSON
```

Without `use`, the rule is only for its own project (`"project"` in the same input), or, with none, only where no project is given. `"use": "person"` opens it to any project of yours.

## 2. Say what it rests on

Save the note of the specification and link the two:

```sh
npm run cortex -- depends add ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite <rule_id> <specification_id>
```

A program can propose the same with `cortex_propose_link`. You see both notes whole in `proposals show`, and nothing is linked until your yes.

## 3. Ask

```sh
echo '{"record_id": "<rule_id>", "expected_version": 1, "scope": {"origin": "A", "format": "v1"}}' \
  | npm run cortex -- usable ~/cortex-demo/scope.json ~/cortex-demo/cortex.sqlite
```

The reply is `{"schema_version": 1, "record_id": "…", "expected_version": 1, "usable": true, "reason": null}`. Over MCP the tool is `cortex_usable`. If `usable` is `false`, do not apply the rule:

| Case | `reason` |
|---|---|
| The specification of A is withdrawn: the rule of A | `condition_not_met` |
| The rule of B, with its own specification, asked for origin B | none: `usable` is `true` |
| Origin A with format v2, for which no rule was saved | `scope_mismatch`, or `condition_not_met` if the rule asked about has also lost its condition |
| The rule was corrected | `corrected` |
| The rule was withdrawn | `withdrawn` |
| The date of the rule, or of a note it rests on, came ([review dates](review-dates.md)) | `review_date_passed` |
| It still waits for your yes (the identifier is that of the proposal) | `pending` |

`pending` is told only when Cortex knows your proposal store: with `--default`, with the variable `CORTEX_PROPOSALS_DB`, or in an MCP server launched with `--proposals`.

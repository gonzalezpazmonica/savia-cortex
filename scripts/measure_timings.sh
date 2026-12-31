#!/usr/bin/env bash
# Asserts the bounds on how long things take, which the battery only reports. Run it on an idle machine.
set -euo pipefail
cd "$(dirname "$0")/.."
# A home of its own: nothing below may look into the state of whoever runs this.
home="$(mktemp -d)"
trap 'rm -rf "$home"' EXIT
unset CORTEX_STATE_DIR XDG_STATE_HOME
export HOME="$home"
CORTEX_TEST_MEASURE=1 \
  node --experimental-strip-types --import ./tests/support/state_dir.ts --test --test-concurrency=1 \
  tests/mcp_cancellation.test.ts tests/mcp_disconnect.test.ts tests/mcp_live_visibility.test.ts \
  tests/mcp_propose.test.ts tests/research_assisted_search.test.ts tests/threat_inventory.test.ts \
  tests/copia_diaria.test.ts \
  tests/attention.test.ts tests/backup_set_export.test.ts tests/context.test.ts tests/explain.test.ts \
  tests/tidy_rules.test.ts tests/tidy_union.test.ts tests/union_withdrawal.test.ts tests/uses.test.ts

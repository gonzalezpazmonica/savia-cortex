#!/usr/bin/env bash
# Asserts the bounds on how long things take, which the battery only reports. Run it on an idle machine.
set -euo pipefail
cd "$(dirname "$0")/.."
state="$(mktemp -d)"
trap 'rm -rf "$state"' EXIT
CORTEX_TEST_MEASURE=1 CORTEX_STATE_DIR="$state" \
  node --experimental-strip-types --import ./tests/support/state_dir.ts --test --test-concurrency=1 \
  tests/mcp_cancellation.test.ts tests/mcp_disconnect.test.ts tests/mcp_live_visibility.test.ts \
  tests/mcp_propose.test.ts tests/research_assisted_search.test.ts tests/threat_inventory.test.ts

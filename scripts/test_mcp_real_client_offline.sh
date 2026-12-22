#!/usr/bin/env bash
# G2 slices S1 to S3 acceptance run: the real-client MCP conformance test and the S2 limits and cancellation tests inside a new
# network namespace, so the run cannot reach the network. Packages must already be
# installed (npm ci --ignore-scripts happens before, with network, and is recorded).
set -euo pipefail

if [[ "$(uname -s)" != Linux ]] || ! command -v unshare >/dev/null; then
  echo "Offline verification requires Linux and util-linux unshare." >&2
  exit 2
fi

host_net_namespace=$(readlink /proc/self/ns/net)
unshare --user --net -- bash -euo pipefail -c '
  isolated_net_namespace=$(readlink /proc/self/ns/net)
  if [[ "$isolated_net_namespace" == "$1" ]]; then
    echo "Offline verification failed to enter a new network namespace." >&2
    exit 1
  fi
  while IFS=: read -r interface counters; do
    if [[ -n "$counters" && "${interface//[[:space:]]/}" != lo ]]; then
      echo "Offline verification found an unexpected network interface." >&2
      exit 1
    fi
  done < /proc/net/dev
  printf "Real-client MCP conformance (S1), limits and cancellation (S2), envelope and error table (S3) in an isolated Linux network namespace (%s, node %s, interfaces: lo only)\n" "$(uname -m)" "$(node --version)"
  exec node --experimental-strip-types --import ./tests/support/state_dir.ts --test tests/mcp_real_client.test.ts tests/mcp_cancellation.test.ts tests/mcp_envelope.test.ts tests/mcp_error_table.test.ts
' cortex-offline "$host_net_namespace"

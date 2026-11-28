#!/usr/bin/env bash
# Run the provisioned runtime checks without the host network on Linux.
set -euo pipefail

if [[ "$(uname -s)" != Linux ]] || ! command -v unshare >/dev/null; then
  echo "Offline verification requires Linux and util-linux unshare." >&2
  exit 2
fi

host_net_namespace=$(readlink /proc/self/ns/net)
unshare --user --map-current-user --net -- bash -euo pipefail -c '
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
  printf "Runtime verification in an isolated Linux network namespace (%s, %s)\n" "$(uname -m)" "$(node --version)"
  exec node --experimental-strip-types tests/offline_smoke.ts
' cortex-offline "$host_net_namespace"

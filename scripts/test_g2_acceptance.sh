#!/usr/bin/env bash
# G2 slice S8 acceptance run (EC-04, read side): the tests of slices S1 to S4, then the
# real-client scenario of S1, all inside a new network namespace. The run fails if the
# namespace has any interface besides loopback. Packages must already be installed
# (installed before, with network, and recorded).
#
# Namespace: `unshare --user --map-current-user --net`, as scripts/test_offline.sh. A host
# that denies the uid map gets `unshare --user --net` instead, and the output says so; the
# receipt must record which one ran.
# CORTEX_NET_DEV (default /proc/net/dev) is the interface list the guard reads; tests point
# it at a fixture because they cannot create a real interface.
set -euo pipefail

if [[ "$(uname -s)" != Linux ]] || ! command -v unshare >/dev/null; then
  echo "Offline verification requires Linux and util-linux unshare." >&2
  exit 2
fi

if unshare --user --map-current-user --net -- true 2>/dev/null; then
  mode="--user --map-current-user --net"
  note="namespace: unshare --user --map-current-user --net"
elif unshare --user --net -- true 2>/dev/null; then
  mode="--user --net"
  note="namespace: uid map denied by this host; fallback: unshare --user --net"
else
  echo "Offline verification requires Linux and util-linux unshare." >&2
  exit 2
fi

host_net_namespace=$(readlink /proc/self/ns/net)
# shellcheck disable=SC2086
unshare $mode -- bash -euo pipefail -c '
  isolated_net_namespace=$(readlink /proc/self/ns/net)
  if [[ "$isolated_net_namespace" == "$1" ]]; then
    echo "Offline verification failed to enter a new network namespace." >&2
    exit 1
  fi
  seen_loopback=no
  while IFS=: read -r interface counters; do
    if [[ -n "$counters" ]]; then
      if [[ "${interface//[[:space:]]/}" == lo ]]; then
        seen_loopback=yes
      else
        echo "Offline verification found an unexpected network interface." >&2
        exit 1
      fi
    fi
  done < "${CORTEX_NET_DEV:-/proc/net/dev}"
  if [[ "$seen_loopback" != yes ]]; then
    echo "Offline verification found no loopback interface." >&2
    exit 1
  fi
  printf "%s\n" "$2"
  printf "G2 acceptance (EC-04 read side) in an isolated Linux network namespace (%s, node %s, interfaces: lo only)\n" "$(uname -m)" "$(node --version)"
  run() {
    printf "== %s\n" "$1"
    shift
    node --experimental-strip-types --test "$@"
  }
  run "slice S1: independent client, capability surface, stdout hygiene" \
    tests/mcp_independent_client.test.ts tests/mcp_capability_surface.test.ts tests/mcp_stdout_hygiene.test.ts
  run "slice S2: limits, cancellation, disconnect" \
    tests/mcp_limits.test.ts tests/mcp_cancellation.test.ts tests/mcp_disconnect.test.ts
  run "slice S3: envelope, error table" \
    tests/mcp_envelope.test.ts tests/mcp_error_table.test.ts
  run "slice S4: cortex_get and equal denial" \
    tests/mcp_get.test.ts
  run "real-client scenario (S1, third-party client, with the S2 to S4 probes)" \
    tests/mcp_real_client.test.ts
  echo "G2 acceptance run passed"
' cortex-g2-acceptance "$host_net_namespace" "$note"

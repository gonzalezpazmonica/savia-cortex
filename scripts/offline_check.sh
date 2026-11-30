#!/usr/bin/env bash
# Run the offline store scenario (tests/offline_smoke.ts) with the network denied.
#
#   bash scripts/offline_check.sh
#
# Mode 1 (namespace): when unprivileged user namespaces are allowed, delegate to
#   scripts/test_offline.sh (new network namespace with no interfaces besides lo).
# Mode 2 (strace): otherwise, run the scenario under
#   strace -f -e trace=connect -e inject=connect:error=ENETUNREACH
#   so every connect() in the process tree fails, after a canary proves the injection works.
#   The trace must show zero connect() to AF_INET/AF_INET6 that succeeded; any attempt
#   (even a blocked one) also fails the check, because the offline scenario must not try.
#   Limit: only connect() is denied. sendto/sendmsg/sendmmsg are traced but not injected (strace
#   cannot filter injection by address family, and failing every sendmsg would also break local
#   Unix sockets), so an unconnected UDP datagram can still leave. Mode 2 therefore *detects*
#   any IPv4/IPv6 attempt and fails on it; it does not deny all traffic like mode 1 does.
# Exits 2 when neither mode is available. Never uses sudo.
#
# CORTEX_OFFLINE_MODE=auto|namespace|strace forces a mode (default auto).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$root"
say() { echo "offline_check: $*"; }
mode=${CORTEX_OFFLINE_MODE:-auto}

namespace_available() {
  [[ "$(uname -s)" == Linux ]] && command -v unshare >/dev/null &&
    unshare --user --map-current-user --net -- true 2>/dev/null
}

strace_available() {
  [[ "$(uname -s)" == Linux ]] && command -v strace >/dev/null &&
    strace -f -qq -e trace=connect -e inject=connect:error=ENETUNREACH -o /dev/null -- true 2>/dev/null
}

case "$mode" in
  auto|namespace|strace) ;;
  *) say "unknown CORTEX_OFFLINE_MODE=$mode (expected auto, namespace or strace)." >&2; exit 2 ;;
esac

if [[ "$mode" != strace ]] && namespace_available; then
  say "mode 1 (namespace): unshare --user --net is permitted; running scripts/test_offline.sh."
  exec bash scripts/test_offline.sh
fi
if [[ "$mode" == namespace ]]; then
  say "mode 1 (namespace) requested but unshare --user --net is not permitted here." >&2
  exit 2
fi
if ! strace_available; then
  say "no offline mode available: unshare --user --net is not permitted and strace with" \
    "connect injection is not usable. Nothing was run." >&2
  exit 2
fi

traces=$(mktemp -d "${TMPDIR:-/tmp}/cortex-offline-check.XXXXXX")
trap 'rm -rf -- "$traces"' EXIT

traced() {
  local prefix=$1
  shift
  strace -f -ff -qq -e trace=connect,sendto,sendmsg,sendmmsg -e inject=connect:error=ENETUNREACH \
    -o "$traces/$prefix" -- "$@"
}

# Lines that address an IPv4/IPv6 peer, and the connect() among them that were not refused.
inet_lines() { cat "$traces/$1".* 2>/dev/null | grep -E '^(connect|sendto|sendmsg|sendmmsg)\(.*sa_family=AF_INET6?,' || true; }
succeeded() { grep -E '^connect\(' | grep -vE '= -1 E[A-Z]+ .*\(INJECTED\)$' | grep -c . || true; }

# Canary: a TCP connect to loopback must be observed in the trace and refused by injection.
canary=$(traced canary node -e '
  const socket = require("node:net").connect(9, "127.0.0.1");
  socket.on("connect", () => { console.log("connected"); socket.destroy(); });
  socket.on("error", error => console.log(error.code));
' || true)
canary_lines=$(inet_lines canary)
if [[ "$canary" != ENETUNREACH || -z "$canary_lines" || "$(succeeded <<<"$canary_lines")" != 0 ]]; then
  say "strace connect injection did not block the loopback canary (got '${canary}'); refusing to" \
    "report an offline result." >&2
  exit 2
fi

say "mode 2 (strace): unshare --user --net is not permitted; every connect() is injected to fail" \
  "with ENETUNREACH ($(uname -m), $(node --version), $(strace -V | head -n1))."
status=0
traced scenario node --experimental-strip-types tests/offline_smoke.ts || status=$?

if ! compgen -G "$traces/scenario.*" >/dev/null; then
  say "FAIL: strace left no trace for the scenario." >&2
  exit 1
fi
lines=$(inet_lines scenario)
attempts=$(grep -c . <<<"$lines" || true)
successes=$(succeeded <<<"$lines")
say "trace: $attempts IPv4/IPv6 network call(s), $successes successful connect(s)."
if ((attempts > 0)); then
  say "network calls found in the trace:" >&2
  head -n 20 <<<"$lines" >&2
fi
if ((status != 0)); then
  say "FAIL: the offline scenario exited with status $status." >&2
  exit 1
fi
if ((successes > 0 || attempts > 0)); then
  say "FAIL: the offline scenario tried to reach the network." >&2
  exit 1
fi
say "PASS: offline store scenario completed with zero IPv4/IPv6 connections."

#!/usr/bin/env bash
# Run the offline store scenario (tests/offline_smoke.ts) with the network denied.
#
#   bash scripts/offline_check.sh
#
# Mode 1 (namespace): when `unshare --user --net --map-current-user` works, delegate to
#   scripts/test_offline.sh (new network namespace with no interfaces besides lo).
# Auto mode fails closed: if that probe fails, nothing runs and the exit status is 2. The
#   weaker strace path is taken only when CORTEX_OFFLINE_MODE=strace asks for it, and its
#   output says it is weaker (it detects network attempts, it does not deny them).
# Mode 2 (strace): run the scenario under
#   strace -f -e trace=connect -e inject=connect:error=ENETUNREACH
#   so every connect() in the process tree fails, after a canary proves the injection works.
#   The trace must show zero connect() to AF_INET/AF_INET6 that succeeded; any attempt
#   (even a blocked one) also fails the check, because the offline scenario must not try.
#   Limit: only connect() is denied. sendto/sendmsg/sendmmsg are traced but not injected (strace
#   cannot filter injection by address family, and failing every sendmsg would also break local
#   Unix sockets), so an unconnected UDP datagram can still leave. Mode 2 therefore *detects*
#   any IPv4/IPv6 attempt and fails on it; it does not deny all traffic like mode 1 does.
# Exits 2 when the requested mode is not available. Never uses sudo.
#
# CORTEX_OFFLINE_MODE=auto|namespace|strace selects a mode (default auto = namespace only).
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

if [[ "$mode" != strace ]]; then
  if namespace_available; then
    say "mode 1 (namespace): unshare --user --net --map-current-user is permitted; running scripts/test_offline.sh."
    exec bash scripts/test_offline.sh
  fi
  say "FAIL CLOSED: the namespace probe 'unshare --user --net --map-current-user -- true' failed" \
    "(no unshare, not Linux, or the host denies the uid map, e.g. AppArmor" \
    "kernel.apparmor_restrict_unprivileged_userns=1). Nothing was run and no offline result is reported." >&2
  if [[ "$mode" == auto ]]; then
    say "To run the WEAKER strace path knowingly (it detects network attempts, it does not deny them)," \
      "set CORTEX_OFFLINE_MODE=strace." >&2
  fi
  exit 2
fi
if ! strace_available; then
  say "strace mode requested but strace with" \
    "connect injection is not usable here. Nothing was run." >&2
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

say "mode 2 (strace), WEAKER than mode 1: requested with CORTEX_OFFLINE_MODE=strace; every connect() is" \
  "injected to fail with ENETUNREACH, but UDP sendto/sendmsg are only detected, not denied ($(uname -m), $(node --version), $(strace -V | head -n1))."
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
say "PASS (weaker path): offline store scenario completed with zero IPv4/IPv6 connections detected;" \
  "network attempts are detected, not denied, so this is not a namespace-isolated result."

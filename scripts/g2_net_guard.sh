# Interface guard of scripts/test_g2_acceptance.sh. Sourced, not run.
# cortex_check_interfaces FILE: FILE is in /proc/net/dev format. Succeeds only if it lists
# loopback and nothing else. The acceptance script always passes /proc/self/net/dev; the
# argument exists so tests can feed fixtures to this function, never to the script.
cortex_check_interfaces() {
  local seen_loopback=no interface counters
  while IFS=: read -r interface counters; do
    if [[ -n "$counters" ]]; then
      if [[ "${interface//[[:space:]]/}" == lo ]]; then
        seen_loopback=yes
      else
        echo "Offline verification found an unexpected network interface." >&2
        return 1
      fi
    fi
  done < "$1"
  if [[ "$seen_loopback" != yes ]]; then
    echo "Offline verification found no loopback interface." >&2
    return 1
  fi
}

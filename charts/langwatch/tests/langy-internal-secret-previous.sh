#!/usr/bin/env bash
#
# Renders the chart and asserts how the previous Langy internal secret reaches
# the processes during a LANGY_INTERNAL_SECRET rotation.
#
# The app, the workers and the Langy agent each accept the bearer secret in
# LANGY_INTERNAL_SECRET_PREVIOUS while it is set. A process missing it refuses
# every call from a pod still sending the other value, so the variable must
# reach all three together, and none of them when unset.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/langy-internal-secret-previous.sh

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

fail() {
  echo "FAIL [$1]: $2"
  failures=$((failures + 1))
}

# The lines that follow `- name: <var>` inside ONE template's Source block, up
# to the next list item, without comments and blank lines.
env_entry_in() {
  local render="$1" src="$2" var="$3"
  awk -v want="$src" -v var="$var" '
    /^# Source:/ { insrc = (index($0, want) > 0); inentry = 0 }
    insrc && /^[[:space:]]*- name:[[:space:]]/ {
      inentry = ($0 ~ "- name: " var "$")
      next
    }
    /^[[:space:]]*(#|$)/ { next }
    insrc && inentry { sub(/^[[:space:]]*/, ""); print }
  ' "$render"
}

PREVIOUS="LANGY_INTERNAL_SECRET_PREVIOUS"
PROCESSES=(
  "app/deployment.yaml"
  "workers/deployment.yaml"
  "langyagent/templates/deployment.yaml"
)

# Verifies: an install that names no previous key renders no such variable
test_unset_renders_nothing() {
  local out="${TMPDIR:-/tmp}/langy-internal-previous-unset.yaml"
  helm template t . --set autogen.enabled=true --set langyagent.chartManaged=true >"$out"
  local found
  found="$(grep -c "$PREVIOUS" "$out" || true)"
  if [[ "$found" != "0" ]]; then
    fail "unset" "the render carries $found $PREVIOUS line(s) although no previous key is named."
  fi
}

# Verifies: a named previous key reaches the app, the workers and the agent as
# a reference to the shared Secret
test_named_key_reaches_every_process() {
  local out="${TMPDIR:-/tmp}/langy-internal-previous-set.yaml"
  helm template t . --set autogen.enabled=true --set langyagent.chartManaged=true \
    --set langyagent.secrets.internalSecretPreviousKey=LANGY_INTERNAL_SECRET_PREVIOUS >"$out"
  local process entry
  for process in "${PROCESSES[@]}"; do
    entry="$(env_entry_in "$out" "$process" "$PREVIOUS")"
    if [[ "$entry" != *"key: LANGY_INTERNAL_SECRET_PREVIOUS"* ]]; then
      fail "set-$process" \
        "$process carries '${entry:-<nothing>}' for $PREVIOUS. Every process must accept the previous value, or calls between pods on different values are refused."
    fi
  done
}

test_unset_renders_nothing
test_named_key_reaches_every_process

if [[ $failures -gt 0 ]]; then
  echo
  echo "$failures check(s) failed"
  exit 1
fi

echo "PASS: previous Langy internal secret pinned: (1) unset renders no $PREVIOUS; (2) a named key reaches app, workers and agent"

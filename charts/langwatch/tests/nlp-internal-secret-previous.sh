#!/usr/bin/env bash
#
# Renders the chart and asserts how the previous NLP internal secret reaches
# the NLP service during a LANGWATCH_NLP_INTERNAL_SECRET rotation.
#
# Only the NLP service checks the secret, so it is the only process that reads
# LANGWATCH_NLP_INTERNAL_SECRET_PREVIOUS. The app and the workers send the current
# value and get no previous one.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/nlp-internal-secret-previous.sh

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

PREVIOUS="LANGWATCH_NLP_INTERNAL_SECRET_PREVIOUS"

# @scenario "the chart gives the previous secret to the engine only while it is set"
test_unset_renders_nothing() {
  local out="${TMPDIR:-/tmp}/nlp-internal-previous-unset.yaml"
  helm template t . --set autogen.enabled=true >"$out"
  local found
  found="$(grep -c "$PREVIOUS" "$out" || true)"
  if [[ "$found" != "0" ]]; then
    fail "unset" "the render carries $found $PREVIOUS line(s) although no previous key is named."
  fi
}

# @scenario "the chart gives the previous secret to the engine only while it is set"
test_named_key_reaches_the_nlp_service() {
  local out="${TMPDIR:-/tmp}/nlp-internal-previous-set.yaml"
  helm template t . --set autogen.enabled=true \
    --set langwatch_nlp.secrets.internalSecretPreviousKey=old-nlp-secret >"$out"
  local entry current
  entry="$(env_entry_in "$out" "langwatch_nlp/deployment.yaml" "$PREVIOUS")"
  if [[ "$entry" != *"key: old-nlp-secret"* ]]; then
    fail "set" "the NLP service carries '${entry:-<nothing>}' for $PREVIOUS. Without it, calls from pods on the other value are refused."
  fi
  current="$(env_entry_in "$out" "langwatch_nlp/deployment.yaml" "LANGWATCH_NLP_INTERNAL_SECRET")"
  if [[ "$(grep '^name:' <<<"$entry")" != "$(grep '^name:' <<<"$current")" ]]; then
    fail "set-secret" "$PREVIOUS is not read from the Secret that holds the current value."
  fi
  if [[ "$(grep -c -- "- name: $PREVIOUS" "$out")" != "1" ]]; then
    fail "set-others" "a process other than the NLP service carries $PREVIOUS."
  fi
}

test_unset_renders_nothing
test_named_key_reaches_the_nlp_service

if [[ $failures -gt 0 ]]; then
  echo
  echo "$failures check(s) failed"
  exit 1
fi

echo "PASS: previous NLP internal secret pinned: (1) unset renders no $PREVIOUS; (2) a named key reaches the NLP service alone"

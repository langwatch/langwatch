#!/usr/bin/env bash
# Asserts how the chart sets the longest wait of a write. Pure `helm template`
# and grep, no cluster required.
set -euo pipefail

CHART_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$CHART_DIR"

NAME=ASYNC_INSERT_BUSY_TIMEOUT_MS

fail() { echo "FAIL: $*" >&2; exit 1; }

render() {
  helm template t . -f tests/values-single.yaml --show-only templates/statefulset.yaml "$@"
}

expect_wait() {
  local label="$1" want="$2" out count
  shift 2
  out="$(render "$@")"
  count="$(grep -c "name: $NAME\$" <<<"$out" || true)"
  [ "$count" = 1 ] || fail "$label: $NAME appears $count times, expected once"
  grep -A1 "name: $NAME\$" <<<"$out" | grep -qF "value: \"$want\"" \
    || fail "$label: $NAME is not $want"
  echo "PASS: $label"
}

# @scenario "The chart sets how long a write waits"
test_async_insert_wait() {
  local out values bad
  expect_wait "200 ms by default" 200
  expect_wait "the value reaches the container" 750 --set asyncInsertBusyTimeoutMs=750
  expect_wait "env wins and the name appears once" 1000 --set-string "env.$NAME=1000"

  # A values file gives a float64, which prints as 1e+06 unless converted.
  values="$(mktemp)"
  trap 'rm -f "$values"' RETURN
  echo "asyncInsertBusyTimeoutMs: 1000000" >"$values"
  expect_wait "a large number renders as digits" 1000000 -f "$values"

  out="$(render --set asyncInsertBusyTimeoutMs=null)"
  if grep -q "$NAME" <<<"$out"; then
    fail "without the value the image's default must apply"
  fi
  echo "PASS: without the value the image's default applies"

  for bad in 0 1.5 200ms; do
    echo "asyncInsertBusyTimeoutMs: $bad" >"$values"
    if out="$(helm template t . -f tests/values-single.yaml -f "$values" 2>&1)"; then
      fail "a wait of $bad must be refused"
    fi
    grep -q "asyncInsertBusyTimeoutMs must be" <<<"$out" || fail "the refusal must name the value: $out"
    echo "PASS: a wait of $bad is refused"
  done
}

echo "--- async insert wait assertions ---"
test_async_insert_wait

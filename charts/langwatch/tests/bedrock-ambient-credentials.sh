#!/usr/bin/env bash
#
# Renders the chart and asserts that BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS
# carries one value on the app, the workers, the NLP service and the
# chart-managed gateway (specs/self-hosting/helm-bedrock-ambient-credentials.feature).
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/bedrock-ambient-credentials.sh

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

fail() {
  echo "FAIL [$1]: $2"
  failures=$((failures + 1))
}

render_to() {
  local out="$1"
  shift
  helm template t . --set autogen.enabled=true --set gateway.chartManaged=true "$@" >"$out"
}

# The value each component carries, one "<component>=<value>" line each.
values_by_component() {
  awk '
    /^# Source:/ {
      src = ""
      if (index($0, "templates/app/deployment.yaml")) src = "app"
      else if (index($0, "templates/workers/deployment.yaml")) src = "workers"
      else if (index($0, "templates/langwatch_nlp/deployment.yaml")) src = "nlp"
      else if (index($0, "charts/gateway/templates/configmap.yaml")) src = "gateway"
    }
    src != "" && /- name: BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS$/ {
      getline; sub(/^[[:space:]]*value:[[:space:]]*/, ""); gsub(/"/, ""); print src "=" $0
    }
    src == "gateway" && /^[[:space:]]*BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS:/ {
      v = $2; gsub(/"/, "", v); print src "=" v
    }
  ' "$1" | sort
}

expect_all() {
  local label="$1" want="$2" out="$3"
  local got expected
  got="$(values_by_component "$out")"
  expected="$(printf 'app=%s\ngateway=%s\nnlp=%s\nworkers=%s\n' "$want" "$want" "$want" "$want")"
  if [[ "$got" != "$expected" ]]; then
    fail "$label" "expected every component at '$want', got:
$got"
    return
  fi
  echo "ok   [$label]"
}

out="${TMPDIR:-/tmp}/bedrock-ambient-credentials.yaml"

# @scenario "Bedrock ambient credentials stay off on every component by default"
test_off_by_default() {
  render_to "$out"
  expect_all "default-off" "false" "$out"
}

# @scenario "One global value turns Bedrock ambient credentials on for every component"
test_global_value_turns_it_on_everywhere() {
  render_to "$out" --set global.bedrockAmbientCredentials=true
  expect_all "global-on" "true" "$out"
}

test_off_by_default
test_global_value_turns_it_on_everywhere

if [[ "$failures" -gt 0 ]]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "all Bedrock ambient credential assertions passed"

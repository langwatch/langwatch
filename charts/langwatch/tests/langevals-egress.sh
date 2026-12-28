#!/usr/bin/env bash
#
# Renders the chart and asserts the outbound policy the evaluations service
# receives: BLOCK_LOCAL_HTTP_CALLS as the NLP service has it unless langevals sets
# its own, the allow-lists of both joined, and both left to the operator when
# extraEnvs names them.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/langevals-egress.sh

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

# Prints only the evaluations Deployment, so a value from another component can
# never satisfy an assertion.
render_langevals() {
  # shellcheck disable=SC2086
  helm template lw . --set autogen.enabled=true --set langevals.enabled=true $1 | awk '
    /^# Source: langwatch\/templates\/langevals\/deployment\.yaml/ { grab=1 }
    grab && /^# Source:/ && !/langevals\/deployment\.yaml/ { grab=0 }
    grab { print }
  '
}

# value_of NAME prints the value of the first env entry NAME, or nothing.
value_of() {
  awk -v name="$2" '
    found == 1 && /value:/ { sub(/.*value: */, ""); gsub(/"/, ""); print; found = 2 }
    $0 ~ "- name: " name "$" && found == 0 { found = 1 }
  ' <<<"$1"
}

count_of() {
  grep -c -- "- name: $2\$" <<<"$1" || true
}

expect() {
  local label=$1 got=$2 want=$3
  if [ "$got" != "$want" ]; then
    echo "FAIL: $label: got '$got', want '$want'"
    failures=$((failures + 1))
  else
    echo "ok: $label"
  fi
}

# @scenario "the evaluations service reaches the same model servers as the NLP service by default"
test_follows_the_nlp_service() {
  local block
  block=$(render_langevals "")
  expect "default BLOCK_LOCAL_HTTP_CALLS" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "false"
  expect "default has no ALLOWED_PROXY_HOSTS" "$(count_of "$block" ALLOWED_PROXY_HOSTS)" "0"
}

# @scenario "blocking private addresses for the install blocks them for evaluators too"
test_follows_a_block() {
  local block
  block=$(render_langevals "--set langwatch_nlp.security.blockLocalHTTPCalls=true --set langwatch_nlp.security.allowedProxyHosts[0]=litellm.example --set langevals.security.allowedProxyHosts[0]=vllm.example")
  expect "NLP block followed" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "true"
  expect "both allow-lists" "$(value_of "$block" ALLOWED_PROXY_HOSTS)" "vllm.example,litellm.example"
  block=$(render_langevals "--set app.extraEnvs[0].name=BLOCK_LOCAL_HTTP_CALLS --set-string app.extraEnvs[0].value=true")
  expect "app block followed" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "true"
  block=$(render_langevals "--set langwatch_nlp.extraEnvs[0].name=BLOCK_LOCAL_HTTP_CALLS --set-string langwatch_nlp.extraEnvs[0].value=true --set langwatch_nlp.extraEnvs[1].name=ALLOWED_PROXY_HOSTS --set-string langwatch_nlp.extraEnvs[1].value=litellm.example")
  expect "NLP extraEnvs block followed" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "true"
  expect "NLP extraEnvs allow-list followed" "$(value_of "$block" ALLOWED_PROXY_HOSTS)" "litellm.example"
}

# @scenario "a block set for the evaluations service alone wins"
test_own_setting_wins() {
  local block
  block=$(render_langevals "--set langevals.security.blockLocalHTTPCalls=true")
  expect "own block" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "true"
  block=$(render_langevals "--set langevals.security.blockLocalHTTPCalls=false --set langwatch_nlp.security.blockLocalHTTPCalls=true")
  expect "own opt-out" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "false"
}

# @scenario "the evaluations service reaches the hosts an operator allow-lists"
test_allow_list_and_opt_out() {
  local block
  block=$(render_langevals "--set langevals.security.blockLocalHTTPCalls=false --set langevals.security.allowedProxyHosts[0]=ollama.internal --set langevals.security.allowedProxyHosts[1]=vllm.internal")
  expect "opt-out BLOCK_LOCAL_HTTP_CALLS" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "false"
  expect "ALLOWED_PROXY_HOSTS" "$(value_of "$block" ALLOWED_PROXY_HOSTS)" "ollama.internal,vllm.internal"
}

# @scenario "an operator's extraEnvs entry for the outbound policy wins"
test_extra_envs_win() {
  local block
  block=$(render_langevals "--set langevals.extraEnvs[0].name=BLOCK_LOCAL_HTTP_CALLS --set-string langevals.extraEnvs[0].value=false")
  expect "one BLOCK_LOCAL_HTTP_CALLS entry" "$(count_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "1"
  expect "extraEnvs value" "$(value_of "$block" BLOCK_LOCAL_HTTP_CALLS)" "false"
}

test_follows_the_nlp_service
test_follows_a_block
test_own_setting_wins
test_allow_list_and_opt_out
test_extra_envs_win

if [ "$failures" -gt 0 ]; then
  echo "$failures assertion(s) failed"
  exit 1
fi

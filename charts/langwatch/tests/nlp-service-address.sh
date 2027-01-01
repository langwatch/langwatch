#!/usr/bin/env bash
#
# Renders the chart and asserts LANGWATCH_NLP_SERVICE names an address only when
# an NLP service answers there (specs/self-hosting/helm-nlp-service-address.feature).
# The app reads an absent one as "no NLP service", and an LLM judge's error then says so.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/nlp-service-address.sh

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

fail() {
  echo "FAIL [$1]: $2"
  failures=$((failures + 1))
}

# Every LANGWATCH_NLP_SERVICE value in one component's Deployment, comma separated.
address_of() {
  local render="$1" component="$2"
  awk -v src="langwatch/templates/$component/deployment.yaml" '
    /^# Source:/ { insrc = (index($0, src) > 0) }
    insrc && /- name: LANGWATCH_NLP_SERVICE$/ {
      getline; sub(/^[[:space:]]*value:[[:space:]]*/, ""); gsub(/"/, ""); print
    }
  ' "$render" | paste -sd, -
}

assert_address() {
  local label="$1" want="$2"
  shift 2
  local out="${TMPDIR:-/tmp}/nlp-address-$label.yaml"
  local err="${TMPDIR:-/tmp}/nlp-address-$label.err"
  # langevals is on so that its own Deployment is checked too, whatever the chart's default.
  if ! helm template acme . --set autogen.enabled=true --set langevals.enabled=true "$@" \
    >"$out" 2>"$err"; then
    fail "$label" "render failed:
$(cat "$err")"
    return
  fi
  local component got
  for component in app workers langevals; do
    got="$(address_of "$out" "$component")"
    if [[ "$got" != "$want" ]]; then
      fail "$label" "$component carries LANGWATCH_NLP_SERVICE '$got', expected '$want'."
    fi
  done
}

# @scenario "the default install gives every caller the chart's NLP address"
test_default_install_names_the_chart_service() {
  assert_address default "http://acme-langwatch-nlp:5561"
}

# @scenario "an install without the NLP service names no address"
test_disabled_service_names_no_address() {
  assert_address disabled "" --set langwatch_nlp.enabled=false
}

# @scenario "an NLP service run outside the chart keeps its address"
test_external_service_keeps_its_address() {
  assert_address external "http://shared-nlp:5561" \
    --set langwatch_nlp.enabled=false --set app.upstreams.nlp.name=shared-nlp
  assert_address external-port "http://acme-langwatch-nlp:8080" \
    --set langwatch_nlp.enabled=false --set app.upstreams.nlp.port=8080
}

test_default_install_names_the_chart_service
test_disabled_service_names_no_address
test_external_service_keeps_its_address

if [[ "$failures" -gt 0 ]]; then
  echo "$failures failure(s)"
  exit 1
fi
echo "ok: the NLP service address is given only when a service answers there"

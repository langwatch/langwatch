#!/usr/bin/env bash
#
# Renders the chart and asserts what the app container actually receives for
# each SSO provider.
#
# This executes the template pipeline rather than reading it, because the
# failure this guards against is invisible in the values file: a provider can
# be documented in the README, accepted in values.yaml and validated in
# _helpers.tpl while the Deployment never emits its environment variables at
# all. From the operator's side that is indistinguishable from the provider
# not being supported, and the only thing that tells them apart is rendering
# the chart and looking at the container.
#
# Scenario bindings use the same `@scenario` token as the bats suites,
# expressed as a hash-comment above the test function it verifies. The next
# line that is neither blank nor a comment must be that function.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/sso-providers.sh

set -euo pipefail

cd "$(dirname "$0")/.."

readonly BASE="--set autogen.enabled=true"

failures=0

fail() {
  echo "FAIL [$1]: $2"
  failures=$((failures + 1))
}

# Renders the chart once per flag set and caches the result, printing the PATH
# to the cached manifest rather than its contents. Every assertion otherwise
# pays for a full render, and they mostly ask about the same one.
#
# A path, not a pipe: the readers below stop at the first thing they were
# looking for, and a `cat` whose reader has already exited takes SIGPIPE, which
# `set -o pipefail` turns into a failed run reported against whichever
# assertion happened to be reading. Handing over a file lets each reader open
# it and stop whenever it likes.
#
# A failed render yields an empty manifest rather than killing the run under
# `set -e`, so a chart that stops rendering is reported as the assertion it
# broke. helm's own message is echoed rather than discarded: "got: (empty)" on
# its own does not say why, and the operator would have to reproduce locally.
RENDER_CACHE="$(mktemp -d)"
trap 'rm -rf "$RENDER_CACHE"' EXIT

render() {
  local flags="$1" key out
  key=$(printf '%s' "$flags" | cksum | tr -d ' ')
  out="$RENDER_CACHE/$key.yaml"
  if [[ ! -e "$out" ]]; then
    # shellcheck disable=SC2086
    if ! helm template lw . $flags >"$out" 2>"$out.err"; then
      echo "helm template failed for: $flags" >&2
      cat "$out.err" >&2
      : >"$out"
    fi
  fi
  printf '%s\n' "$out"
}

# Every SSO-related env name in the app Deployment, sorted, one per line.
sso_env_of() {
  local flags="$1"
  awk '
    $0 ~ "^# Source: langwatch/templates/app/deployment.yaml" { grab=1; next }
    grab && /^# Source:/ { grab=0 }
    grab && /- name: (AUTH_PROVIDER|AUTH0_|AZURE_AD_|CLAUDE_|COGNITO_|GITHUB_CLIENT|GITLAB_|GOOGLE_|OKTA_|ONELOGIN_|OIDC_)/ {
      gsub(/^[ -]*name: /, ""); print
    }
  ' "$(render "$flags")" | sort -u
}

# The value of one env var in the app Deployment.
env_value_of() {
  local flags="$1" name="$2"
  awk -v want="$name" '
    $0 ~ "^# Source: langwatch/templates/app/deployment.yaml" { grab=1; next }
    grab && /^# Source:/ { grab=0 }
    grab && $0 ~ "- name: " want "$" { found=1; next }
    found && /value:/ {
      sub(/^[ ]*value: /, ""); gsub(/"/, ""); print; exit
    }
    found && /- name: / { exit }
  ' "$(render "$flags")"
}

# The secret name a given env var reads from, empty if it is an inline value.
env_secret_of() {
  local flags="$1" name="$2"
  awk -v want="$name" '
    $0 ~ "^# Source: langwatch/templates/app/deployment.yaml" { grab=1; next }
    grab && /^# Source:/ { grab=0 }
    grab && $0 ~ "- name: " want "$" { found=1; next }
    found && /secretKeyRef/ { inref=1; next }
    inref && /name:/ { sub(/^[ ]*name: /, ""); gsub(/"/, ""); print; exit }
    found && /- name: / { exit }
  ' "$(render "$flags")"
}

flags_for() {
  local provider="$1"
  echo "$BASE \
    --set app.nextAuth.provider=$provider \
    --set app.nextAuth.providers.$provider.clientId.value=id-$provider \
    --set app.nextAuth.providers.$provider.clientSecret.value=secret-$provider \
    --set app.nextAuth.providers.$provider.issuer.value=https://issuer.$provider.test"
}

# @scenario "Configuring a provider through the chart reaches the container"
test_provider_env_reaches_the_container() {
  local provider prefix flags actual
  for provider in cognito onelogin oidc; do
    prefix=$(echo "$provider" | tr '[:lower:]' '[:upper:]')
    flags=$(flags_for "$provider")
    actual=$(sso_env_of "$flags")

    local expected
    expected=$(printf '%s\n' \
      "AUTH_PROVIDER" \
      "${prefix}_CLIENT_ID" \
      "${prefix}_CLIENT_SECRET" \
      "${prefix}_ISSUER" | sort -u)

    if [[ "$actual" != "$expected" ]]; then
      fail "$provider env" \
        "expected exactly:
$expected
got:
$actual"
    fi

    local selected
    selected=$(env_value_of "$flags" AUTH_PROVIDER)
    if [[ "$selected" != "$provider" ]]; then
      fail "$provider selection" "AUTH_PROVIDER is '$selected', expected '$provider'"
    fi

    local issuer
    issuer=$(env_value_of "$flags" "${prefix}_ISSUER")
    if [[ "$issuer" != "https://issuer.$provider.test" ]]; then
      fail "$provider issuer" "${prefix}_ISSUER is '$issuer'"
    fi
  done
}

# @scenario "Credentials can be supplied as secret references"
test_client_secret_can_come_from_a_secret_reference() {
  local flags secret
  flags="$BASE \
    --set app.nextAuth.provider=cognito \
    --set app.nextAuth.providers.cognito.clientId.value=id-cognito \
    --set app.nextAuth.providers.cognito.clientSecret.secretKeyRef.name=langwatch-sso \
    --set app.nextAuth.providers.cognito.clientSecret.secretKeyRef.key=cognitoClientSecret \
    --set app.nextAuth.providers.cognito.issuer.value=https://issuer.cognito.test"

  secret=$(env_secret_of "$flags" COGNITO_CLIENT_SECRET)
  if [[ "$secret" != "langwatch-sso" ]]; then
    fail "cognito secretKeyRef" \
      "COGNITO_CLIENT_SECRET reads from '$secret', expected 'langwatch-sso'"
  fi
}

# Claude has no issuer: its discovery document is fixed in the app (ADR-268).
# @scenario "The Helm chart hands Claude's id and secret to the app container"
test_claude_credentials_reach_the_container() {
  local flags actual expected value secret name
  flags="$BASE \
    --set app.nextAuth.provider=claude \
    --set app.nextAuth.providers.claude.clientId.value=id-claude \
    --set app.nextAuth.providers.claude.clientSecret.value=secret-claude"
  actual=$(sso_env_of "$flags")
  expected=$(printf '%s\n' AUTH_PROVIDER CLAUDE_CLIENT_ID CLAUDE_CLIENT_SECRET | sort -u)
  if [[ "$actual" != "$expected" ]]; then
    fail "claude env" "expected exactly:
$expected
got:
$actual"
  fi
  value=$(env_value_of "$flags" CLAUDE_CLIENT_ID)
  [[ "$value" == "id-claude" ]] || fail "claude client id" "CLAUDE_CLIENT_ID is '$value'"
  value=$(env_value_of "$flags" CLAUDE_CLIENT_SECRET)
  [[ "$value" == "secret-claude" ]] || fail "claude client secret" "CLAUDE_CLIENT_SECRET is '$value'"

  flags="$BASE \
    --set app.nextAuth.provider=claude \
    --set app.nextAuth.providers.claude.clientId.secretKeyRef.name=langwatch-sso \
    --set app.nextAuth.providers.claude.clientId.secretKeyRef.key=claudeClientId \
    --set app.nextAuth.providers.claude.clientSecret.secretKeyRef.name=langwatch-sso \
    --set app.nextAuth.providers.claude.clientSecret.secretKeyRef.key=claudeClientSecret"
  actual=$(sso_env_of "$flags")
  if [[ "$actual" != "$expected" ]]; then
    fail "claude secretKeyRef env" "expected exactly:
$expected
got:
$actual"
  fi
  for name in CLAUDE_CLIENT_ID CLAUDE_CLIENT_SECRET; do
    secret=$(env_secret_of "$flags" "$name")
    if [[ "$secret" != "langwatch-sso" ]]; then
      fail "claude secretKeyRef" "$name reads from '$secret', expected 'langwatch-sso'"
    fi
  done
}

# A provider left at its defaults must contribute nothing, or an operator who
# configured one identity provider would ship empty credentials for every
# other one the chart declares.
# @scenario "Unconfigured providers contribute no environment variables"
test_unconfigured_providers_emit_nothing() {
  local actual
  actual=$(sso_env_of "$BASE")
  if [[ "$actual" != "AUTH_PROVIDER" ]]; then
    fail "default render" \
      "expected only AUTH_PROVIDER with no provider configured, got:
$actual"
  fi
}

# Earlier charts rendered NEXTAUTH_PROVIDER ahead of app.extraEnvs, so an
# operator's own NEXTAUTH_PROVIDER there won. AUTH_PROVIDER outranks it in the
# app, so rendering one from the default values key would switch such an
# install to email mode on upgrade.
# @scenario "A provider selected in extraEnvs survives the upgrade"
test_provider_in_extra_envs_is_not_overridden() {
  local name flags actual selected
  for name in NEXTAUTH_PROVIDER AUTH_PROVIDER; do
    flags="$BASE \
      --set app.extraEnvs[0].name=$name \
      --set app.extraEnvs[0].value=okta"
    actual=$(sso_env_of "$flags")
    selected=$(env_value_of "$flags" "$name")
    if [[ "$name" == "NEXTAUTH_PROVIDER" && -n "$actual" ]]; then
      fail "extraEnvs $name" \
        "expected the chart to render no AUTH_PROVIDER of its own, got:
$actual"
    fi
    if [[ "$name" == "AUTH_PROVIDER" && "$actual" != "AUTH_PROVIDER" ]]; then
      fail "extraEnvs $name" "expected a single AUTH_PROVIDER entry, got:
$actual"
    fi
    if [[ "$selected" != "okta" ]]; then
      fail "extraEnvs $name value" "$name is '$selected', expected 'okta'"
    fi
  done
}

test_provider_env_reaches_the_container
test_client_secret_can_come_from_a_secret_reference
test_claude_credentials_reach_the_container
test_unconfigured_providers_emit_nothing
test_provider_in_extra_envs_is_not_overridden

if ((failures > 0)); then
  echo
  echo "$failures assertion(s) failed"
  exit 1
fi

echo "All SSO provider chart assertions passed"

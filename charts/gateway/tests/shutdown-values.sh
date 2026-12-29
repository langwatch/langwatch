#!/usr/bin/env bash
#
# Renders the gateway chart and asserts what the pod actually receives for
# shutdown: the two drain settings reaching the container as the env vars
# serve.go reads, and the two ways a values file can ask for a drain the pod
# will not survive.
#
# This executes the template pipeline rather than reading it. A grep for the
# key names passes just as happily when the ConfigMap carries them under a
# name the Go side never reads, and a values file whose drain timing exceeds
# terminationGracePeriodSeconds renders perfectly valid YAML: the only signal
# is a pod killed mid-drain, in production, on a rolling deploy.
#
# Scenario bindings use the same `@scenario` token as the bats suites,
# expressed as a hash-comment above the test function it verifies. The next
# line that is neither blank nor a comment must be that function.
#
# Usage (from charts/gateway):
#   ./tests/shutdown-values.sh

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

fail() {
  echo "FAIL [$1]: $2"
  failures=$((failures + 1))
}

# The rendered chart, or nothing at all if the render failed. Swallowing the
# failure here keeps `set -e` from ending the run before the assertion that
# called it can report which case broke.
render() {
  # shellcheck disable=SC2086
  { helm template gateway . $1 --dry-run 2>/dev/null || true; }
}

# The `Error:` line helm prints when a template calls fail, flattened to one
# line so a case statement can match against it.
render_error() {
  # shellcheck disable=SC2086
  helm template gateway . $1 --dry-run 2>&1 | sed -n '/^Error:/,$p' | grep -v '^Use --debug' | tr '\n' ' ' || true
}

# The value of one key in the rendered ConfigMap.
configmap_value_of() {
  local flags="$1" key="$2"
  render "$flags" | awk -v want="$key" '
    $0 ~ "^# Source: langwatch-gateway/templates/configmap.yaml" { grab=1; next }
    grab && /^# Source:/ { grab=0 }
    grab && $1 == want":" { gsub(/^"|"$/, "", $2); print $2; exit }
  '
}

# @scenario "the drain timing an operator sets is what the pod runs with"
test_drain_timing_reaches_the_configmap() {
  local drain graceful
  drain=$(configmap_value_of "" "SERVER_DRAIN_DELAY_SECONDS")
  graceful=$(configmap_value_of "" "SERVER_GRACEFUL_SECONDS")

  if [ "$drain" != "5" ]; then
    fail "drain delay" "SERVER_DRAIN_DELAY_SECONDS is '${drain:-<absent>}', expected the shutdown.preDrainWaitSeconds default of 5"
  else
    echo "ok   [drain delay] SERVER_DRAIN_DELAY_SECONDS=$drain"
  fi

  if [ "$graceful" != "60" ]; then
    fail "graceful window" "SERVER_GRACEFUL_SECONDS is '${graceful:-<absent>}', expected the shutdown.timeoutSeconds default of 60"
  else
    echo "ok   [graceful window] SERVER_GRACEFUL_SECONDS=$graceful"
  fi

  # An override has to travel too. A ConfigMap that hardcoded the defaults
  # would satisfy every assertion above. The grace period moves with it,
  # because widening the drain past what the pod is granted is refused.
  drain=$(configmap_value_of "--set shutdown.preDrainWaitSeconds=9 --set terminationGracePeriodSeconds=90" "SERVER_DRAIN_DELAY_SECONDS")
  if [ "$drain" != "9" ]; then
    fail "drain delay override" "SERVER_DRAIN_DELAY_SECONDS is '${drain:-<absent>}' after --set shutdown.preDrainWaitSeconds=9"
  else
    echo "ok   [drain delay override] SERVER_DRAIN_DELAY_SECONDS=$drain"
  fi
}

# @scenario "the duration-string shutdown keys are refused by the chart"
test_the_duration_string_keys_are_refused() {
  local entry key err
  for entry in "preDrainWait=5s" "timeout=15s"; do
    key="${entry%%=*}"
    err=$(render_error "--set shutdown.$entry")
    case "$err" in
      *"shutdown.${key}Seconds"*)
        echo "ok   [shutdown.$key] render refused, naming shutdown.${key}Seconds"
        ;;
      "")
        fail "shutdown.$key" "the values file rendered instead of failing; the legacy-key guard is gone"
        ;;
      *)
        fail "shutdown.$key" "render failed without naming the replacement key: $err"
        ;;
    esac
  done
}

# @scenario "a drain budget wider than the pod's grace period is refused"
test_an_unsurvivable_drain_budget_is_refused() {
  local err

  # 5 + 90 + 10 needs 105, and terminationGracePeriodSeconds stays at its
  # default of 75: the kubelet would SIGKILL 30s into the timeout.
  err=$(render_error "--set shutdown.timeoutSeconds=90")
  case "$err" in
    *"terminationGracePeriodSeconds"*105*)
      echo "ok   [timeout override] render refused, naming the 105s it needs"
      ;;
    "")
      fail "timeout override" "shutdown.timeoutSeconds=90 rendered against a 75s grace period"
      ;;
    *)
      fail "timeout override" "render failed without naming the required grace period: $err"
      ;;
  esac

  err=$(render_error "--set shutdown.preDrainWaitSeconds=30")
  case "$err" in
    *"terminationGracePeriodSeconds"*100*)
      echo "ok   [drain override] render refused, naming the 100s it needs"
      ;;
    "")
      fail "drain override" "shutdown.preDrainWaitSeconds=30 rendered against a 75s grace period"
      ;;
    *)
      fail "drain override" "render failed without naming the required grace period: $err"
      ;;
  esac

  # Raising the grace period alongside the drain is the documented way out,
  # and it has to actually work: a guard that cannot be satisfied is a guard
  # operators route around by pinning an old chart.
  if [ -z "$(render "--set shutdown.timeoutSeconds=90 --set terminationGracePeriodSeconds=105")" ]; then
    fail "matched override" "raising terminationGracePeriodSeconds to the required 105 still did not render"
  else
    echo "ok   [matched override] a grace period raised to match renders"
  fi
}

# @scenario "preDrainWaitSeconds + timeoutSeconds MUST be within terminationGracePeriodSeconds"
test_the_default_grace_period_covers_the_default_drain() {
  local grace_period required
  grace_period=$(render "" | awk '/terminationGracePeriodSeconds:/ { print $2; exit }')
  required=$(( 5 + 60 + 10 ))

  if [ -z "$grace_period" ]; then
    fail "default grace period" "terminationGracePeriodSeconds did not render at all"
  elif [ "$grace_period" -lt "$required" ]; then
    fail "default grace period" "terminationGracePeriodSeconds is $grace_period, below the $required the default drain needs"
  else
    echo "ok   [default grace period] terminationGracePeriodSeconds=$grace_period covers the ${required}s default drain"
  fi
}

# @scenario "the voice call drain reaches the pod and fits its grace period"
test_the_voice_drain_reaches_the_pod_and_fits_the_grace_period() {
  local voice err
  voice=$(configmap_value_of "" "LW_GATEWAY_VOICE_DRAIN_SECONDS")
  if [ "$voice" != "40" ]; then
    fail "voice drain" "LW_GATEWAY_VOICE_DRAIN_SECONDS is '${voice:-<absent>}', expected the shutdown.voiceDrainSeconds default of 40"
  else
    echo "ok   [voice drain] LW_GATEWAY_VOICE_DRAIN_SECONDS=$voice"
  fi

  # 570 + 30 + 5 needs 605 against the default 75: the kubelet would kill
  # the pod with calls still open and their final reports unsent.
  err=$(render_error "--set shutdown.voiceDrainSeconds=570")
  case "$err" in
    *"terminationGracePeriodSeconds"*"shutdown.voiceDrainSeconds"*605*)
      echo "ok   [voice drain override] render refused, naming the 605s it needs"
      ;;
    "")
      fail "voice drain override" "shutdown.voiceDrainSeconds=570 rendered against a 75s grace period"
      ;;
    *)
      fail "voice drain override" "render failed without naming the required grace period: $err"
      ;;
  esac

  voice=$(configmap_value_of "--set shutdown.voiceDrainSeconds=570 --set terminationGracePeriodSeconds=605" "LW_GATEWAY_VOICE_DRAIN_SECONDS")
  if [ "$voice" != "570" ]; then
    fail "voice drain matched override" "LW_GATEWAY_VOICE_DRAIN_SECONDS is '${voice:-<absent>}' after raising both values"
  else
    echo "ok   [voice drain matched override] LW_GATEWAY_VOICE_DRAIN_SECONDS=$voice"
  fi
}

# @scenario "the allowed browser origins an operator sets reach the pod"
test_cors_allowed_origins_reach_the_configmap() {
  local origins
  origins=$(configmap_value_of "" "LW_GATEWAY_CORS_ALLOWED_ORIGINS")
  if [ -n "$origins" ]; then
    fail "cors default" "LW_GATEWAY_CORS_ALLOWED_ORIGINS is '$origins', expected empty so CORS stays off"
  else
    echo "ok   [cors default] LW_GATEWAY_CORS_ALLOWED_ORIGINS is empty"
  fi

  origins=$(configmap_value_of "--set security.corsAllowedOrigins={https://app.example.com,http://localhost:5173}" "LW_GATEWAY_CORS_ALLOWED_ORIGINS")
  if [ "$origins" != "https://app.example.com,http://localhost:5173" ]; then
    fail "cors override" "LW_GATEWAY_CORS_ALLOWED_ORIGINS is '${origins:-<absent>}', expected the two origins comma-joined"
  else
    echo "ok   [cors override] LW_GATEWAY_CORS_ALLOWED_ORIGINS=$origins"
  fi
}

# @scenario "extra CA certificates an operator names are trusted by the pod"
test_extra_ca_certs_reach_the_pod() {
  local rendered
  rendered=$(render "")
  if grep -q -e 'SSL_CERT_DIR' -e 'extra-ca-certs' <<<"$rendered"; then
    fail "ca default" "the default render mounts a CA ConfigMap or sets SSL_CERT_DIR"
  else
    echo "ok   [ca default] no CA mount, no SSL_CERT_DIR"
  fi

  rendered=$(render "--set security.extraCACertsConfigMap=internal-ca")
  if ! grep -A1 'name: SSL_CERT_DIR' <<<"$rendered" | grep -q 'value: /etc/langwatch/ca'; then
    fail "ca override" "SSL_CERT_DIR does not name /etc/langwatch/ca"
  elif ! grep -A2 'mountPath: /etc/langwatch/ca' <<<"$rendered" | grep -q 'readOnly: true'; then
    fail "ca override" "the CA directory is not mounted read-only at /etc/langwatch/ca"
  elif ! grep -A2 'name: extra-ca-certs' <<<"$rendered" | grep -A1 'configMap:' | grep -q 'name: internal-ca'; then
    fail "ca override" "the mounted volume does not come from the internal-ca ConfigMap"
  else
    echo "ok   [ca override] internal-ca mounted read-only at /etc/langwatch/ca, SSL_CERT_DIR set"
  fi
}

# publicUrl becomes A2A_PUBLIC_BASE_URL; unset renders no key, so card calls are refused.
test_the_public_url_reaches_the_a2a_proxy() {
  local base
  base=$(configmap_value_of "" "A2A_PUBLIC_BASE_URL")
  if [ -n "$base" ]; then
    fail "a2a base default" "A2A_PUBLIC_BASE_URL is '$base', expected absent"
  else
    echo "ok   [a2a base default] A2A_PUBLIC_BASE_URL is absent"
  fi

  base=$(configmap_value_of "--set publicUrl=https://gateway.example.com" "A2A_PUBLIC_BASE_URL")
  if [ "$base" != "https://gateway.example.com" ]; then
    fail "a2a base override" "A2A_PUBLIC_BASE_URL is '${base:-<absent>}', expected https://gateway.example.com"
  else
    echo "ok   [a2a base override] A2A_PUBLIC_BASE_URL=$base"
  fi
}

# The metrics listener is opt-in: off renders no key, on renders the switch, the port and the secret.
test_the_metrics_listener_is_opt_in() {
  local exporter port rendered
  exporter=$(configmap_value_of "" "OTEL_METRICS_EXPORTER")
  if [ -n "$exporter" ]; then
    fail "metrics default" "OTEL_METRICS_EXPORTER is '$exporter', expected absent"
  else
    echo "ok   [metrics default] OTEL_METRICS_EXPORTER is absent"
  fi

  exporter=$(configmap_value_of "--set metrics.enabled=true" "OTEL_METRICS_EXPORTER")
  port=$(configmap_value_of "--set metrics.enabled=true --set metrics.port=9470" "OTEL_EXPORTER_PROMETHEUS_PORT")
  rendered=$(render "--set metrics.enabled=true")
  if [ "$exporter" != "otlp,prometheus" ] || [ "$port" != "9470" ]; then
    fail "metrics enabled" "OTEL_METRICS_EXPORTER='${exporter:-<absent>}', OTEL_EXPORTER_PROMETHEUS_PORT='${port:-<absent>}'"
  elif ! grep -q 'name: METRICS_API_KEY' <<<"$rendered"; then
    fail "metrics enabled" "METRICS_API_KEY is not injected from the Secret"
  else
    echo "ok   [metrics enabled] exporter=$exporter port=$port, METRICS_API_KEY injected"
  fi
}

# @scenario "an operator sets an outbound proxy on the gateway"
test_extra_envs_reach_the_pod() {
  local rendered err key keys full
  rendered=$(render "--set extraEnvs[0].name=HTTPS_PROXY --set extraEnvs[0].value=http://proxy.test:3128")
  if grep -A1 'name: HTTPS_PROXY' <<<"$rendered" | grep -q 'value: http://proxy.test:3128'; then
    echo "ok   [extraEnvs] HTTPS_PROXY reaches the container"
  else
    fail "extraEnvs" "HTTPS_PROXY did not reach the gateway container"
  fi

  err=$(render_error "--set extraEnvs[0].name=LW_GATEWAY_JWT_SECRET --set extraEnvs[0].value=x")
  case "$err" in
    *"extraEnvs sets LW_GATEWAY_JWT_SECRET"*) echo "ok   [extraEnvs] a name the chart sets is refused" ;;
    *) fail "extraEnvs" "LW_GATEWAY_JWT_SECRET in extraEnvs was not refused: ${err:-it rendered}" ;;
  esac

  # Every key of the ConfigMap, the optional ones included: an env entry
  # would win over it without a word.
  full="--set metrics.enabled=true --set otel.endpoint=http://otel.test:4318 --set publicUrl=https://gateway.test"
  keys=$(render "$full" | awk '
    $0 ~ "^# Source: langwatch-gateway/templates/configmap.yaml" { grab=1; next }
    grab && /^# Source:/ { grab=0 }
    grab && match($0, /^  [A-Z][A-Z0-9_]*:/) { print substr($1, 1, length($1) - 1) }
  ')
  case "$keys" in
    *OTEL_OTLP_ENDPOINT*) ;;
    *) fail "extraEnvs" "the ConfigMap's keys could not be read" ;;
  esac
  for key in $keys; do
    err=$(render_error "$full --set extraEnvs[0].name=$key --set extraEnvs[0].value=x")
    case "$err" in
      *"extraEnvs sets $key,"*) ;;
      *) fail "extraEnvs" "$key in extraEnvs was not refused: ${err:-it rendered}" ;;
    esac
  done
  echo "ok   [extraEnvs] tried every ConfigMap key: $(wc -w <<<"$keys")"
}

test_drain_timing_reaches_the_configmap
test_extra_envs_reach_the_pod
test_the_metrics_listener_is_opt_in
test_the_public_url_reaches_the_a2a_proxy
test_cors_allowed_origins_reach_the_configmap
test_extra_ca_certs_reach_the_pod
test_the_duration_string_keys_are_refused
test_the_voice_drain_reaches_the_pod_and_fits_the_grace_period
test_an_unsurvivable_drain_budget_is_refused
test_the_default_grace_period_covers_the_default_drain

if [ "$failures" -gt 0 ]; then
  echo
  echo "$failures assertion(s) failed"
  exit 1
fi

echo
echo "all gateway shutdown assertions passed"

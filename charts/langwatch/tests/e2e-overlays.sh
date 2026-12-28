#!/usr/bin/env bash
# E2E tests for the overlay values system.
#
# Validates that every overlay combination renders correctly and that key
# overlay combos produce the expected Kubernetes resources when installed.
#
# Requirements: kind, helm, kubectl, docker
# Environment:
#   KEEP_CLUSTER=true  — skip Kind cluster deletion on exit
#   CLUSTER_NAME       — Kind cluster name (default: lw-overlay)
#   TIMEOUT            — helm --wait timeout in seconds (default: 300)

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-lw-overlay}"
RELEASE="lw"
NAMESPACE="lw-test"
CHART_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TIMEOUT="${TIMEOUT:-300}"
OVERLAYS="${CHART_DIR}/examples/overlays"

# Source shared helpers
# shellcheck source=../../lib/test-helpers.sh
source "$(cd "$(dirname "$0")/../../lib" && pwd)/test-helpers.sh"

# Temp files registered here are removed on exit, however the script exits.
TMP_FILES=()
cleanup_all() {
  rm -f "${TMP_FILES[@]:-}"
  cleanup_cluster
}
trap cleanup_all EXIT

# ─── Helpers ──────────────────────────────────────────────────────────────────

# Render templates and capture output (no cluster needed)
tmpl() {
  helm template "$RELEASE" "$CHART_DIR" "$@" 2>&1
}

# Render only a single template (no cluster needed) — scopes assertions to one
# resource so env vars set on other deployments (workers/nlp also set
# LANGWATCH_ENDPOINT) can't mask a missing one on the app deployment.
tmpl_only() {
  local only="$1"; shift
  helm template "$RELEASE" "$CHART_DIR" --show-only "$only" "$@" 2>&1
}

# Check rendered YAML contains a string (uses <<< to avoid broken pipe with large output)
assert_contains() {
  local label="$1" haystack="$2" needle="$3"
  if grep -qF -- "$needle" <<< "$haystack"; then
    pass "$label"
  else
    fail "$label: expected to find '$needle'"
  fi
}

# Check rendered YAML does NOT contain a string
assert_not_contains() {
  local label="$1" haystack="$2" needle="$3"
  if grep -qF -- "$needle" <<< "$haystack"; then
    fail "$label: expected NOT to find '$needle'"
  else
    pass "$label"
  fi
}

# Count occurrences of a pattern in rendered YAML
count_matches() {
  local haystack="$1" pattern="$2"
  # grep -c already prints 0 when there are no matches; it just exits 1. The
  # `|| echo 0` form would append a SECOND line, and the caller's (( n >= 10 ))
  # then dies with an arithmetic syntax error instead of reporting the count.
  grep -c -- "$pattern" <<< "$haystack" || true
}

# Render with the standard prod+ingress overlays; extra args override per case.
tmpl_ingress() {
  tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" -f "${OVERLAYS}/access-ingress.yaml" "$@"
}
render_ingress()   { tmpl_only "templates/ingress.yaml" --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" -f "${OVERLAYS}/access-ingress.yaml" "$@"; }
render_blackhole() { tmpl_only "templates/blackhole-service.yaml" --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" -f "${OVERLAYS}/access-ingress.yaml" "$@"; }

# Assert the chart refuses to render, and for the stated reason — a bare
# exit-code check would go green on any unrelated template error.
# `out=$(...) && rc=0 || rc=$?` keeps helm's status without a `set -e` abort.
assert_render_refuses() {
  local label="$1" reason="$2"; shift 2
  local out rc
  out=$(tmpl_ingress "$@") && rc=0 || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    fail "$label: expected helm to refuse, got exit 0"
  elif ! grep -qF "$reason" <<< "$out"; then
    fail "$label: refused, but not for the expected reason (wanted '$reason')"
  else
    pass "$label"
  fi
}

# Negative control for the guards above.
assert_render_succeeds() {
  local label="$1"; shift
  local out rc
  out=$(tmpl_ingress "$@") && rc=0 || rc=$?
  if [[ "$rc" -eq 0 ]]; then
    pass "$label"
  else
    fail "$label: helm exited ${rc} :: $(head -3 <<< "$out")"
  fi
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Template rendering — every overlay combo renders without error
# ─────────────────────────────────────────────────────────────────────────────
test_template_rendering() {
  sep; info "Suite: template rendering (all overlay combos)"

  local combos=(
    "size-minimal + nodeport"
    "size-dev + nodeport"
    "size-prod + ingress"
    "size-ha + ingress"
    "size-dev + nodeport + local-images"
    "size-prod + ingress + clickhouse-external"
    "size-prod + ingress + clickhouse-replicated"
    "size-prod + ingress + postgres-external"
    "size-prod + ingress + redis-external"
    "size-prod + ingress + redis-valkey"
    "size-prod + ingress + postgres-external + redis-external"
    "size-ha + ingress + clickhouse-replicated + cold-storage-s3"
    "size-ha + ingress + postgres-external + redis-external + cold-storage-s3"
  )

  local flags_map
  declare -A flags_map=(
    ["size-minimal + nodeport"]="-f ${OVERLAYS}/size-minimal.yaml -f ${OVERLAYS}/access-nodeport.yaml"
    ["size-dev + nodeport"]="-f ${OVERLAYS}/size-dev.yaml -f ${OVERLAYS}/access-nodeport.yaml"
    ["size-prod + ingress"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml"
    ["size-ha + ingress"]="-f ${OVERLAYS}/size-ha.yaml -f ${OVERLAYS}/access-ingress.yaml"
    ["size-dev + nodeport + local-images"]="-f ${OVERLAYS}/size-dev.yaml -f ${OVERLAYS}/access-nodeport.yaml -f ${OVERLAYS}/local-images.yaml"
    ["size-prod + ingress + clickhouse-external"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/clickhouse-external.yaml"
    ["size-prod + ingress + clickhouse-replicated"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/clickhouse-replicated.yaml"
    ["size-prod + ingress + postgres-external"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/postgres-external.yaml"
    ["size-prod + ingress + redis-external"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/redis-external.yaml"
    ["size-prod + ingress + redis-valkey"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/redis-valkey.yaml"
    ["size-prod + ingress + postgres-external + redis-external"]="-f ${OVERLAYS}/size-prod.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/postgres-external.yaml -f ${OVERLAYS}/redis-external.yaml"
    ["size-ha + ingress + clickhouse-replicated + cold-storage-s3"]="-f ${OVERLAYS}/size-ha.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/clickhouse-replicated.yaml -f ${OVERLAYS}/cold-storage-s3.yaml --set clickhouse.objectStorage.bucket=test --set clickhouse.objectStorage.region=us-east-1"
    ["size-ha + ingress + postgres-external + redis-external + cold-storage-s3"]="-f ${OVERLAYS}/size-ha.yaml -f ${OVERLAYS}/access-ingress.yaml -f ${OVERLAYS}/postgres-external.yaml -f ${OVERLAYS}/redis-external.yaml -f ${OVERLAYS}/cold-storage-s3.yaml --set clickhouse.objectStorage.bucket=test --set clickhouse.objectStorage.region=us-east-1"
  )

  for combo in "${combos[@]}"; do
    local flags="${flags_map[$combo]}"
    # shellcheck disable=SC2086
    if tmpl --set autogen.enabled=true $flags > /dev/null; then
      pass "renders: $combo"
    else
      fail "render failed: $combo"
    fi
  done
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Profile rendering — all-in-one profiles render without error
# ─────────────────────────────────────────────────────────────────────────────
test_profile_rendering() {
  sep; info "Suite: profile rendering"

  tmpl -f "${CHART_DIR}/examples/values-local.yaml" > /dev/null \
    && pass "renders: values-local.yaml" \
    || fail "render failed: values-local.yaml"

  tmpl -f "${CHART_DIR}/examples/values-hosted-prod.yaml" > /dev/null \
    && pass "renders: values-hosted-prod.yaml" \
    || fail "render failed: values-hosted-prod.yaml"

  tmpl -f "${CHART_DIR}/examples/values-scalable-prod.yaml" > /dev/null \
    && pass "renders: values-scalable-prod.yaml" \
    || fail "render failed: values-scalable-prod.yaml"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: access-nodeport — verify NodePort service and correct URLs
# ─────────────────────────────────────────────────────────────────────────────
test_access_nodeport() {
  sep; info "Suite: access-nodeport overlay"

  local out
  out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml")

  # Service type = NodePort
  assert_contains "Service type is NodePort" "$out" "type: NodePort"
  assert_contains "NodePort is 30560" "$out" "nodePort: 30560"

  # NEXTAUTH_URL uses port 30560
  assert_contains "NEXTAUTH_URL uses 30560" "$out" "http://localhost:30560"

  # No Ingress resource
  assert_not_contains "No Ingress created" "$out" "kind: Ingress"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: access-ingress — verify Ingress, TLS, and no NodePort
# ─────────────────────────────────────────────────────────────────────────────
test_access_ingress() {
  sep; info "Suite: access-ingress overlay"

  # Capture the exit code rather than letting `set -e` kill the assignment: a
  # render failure here would otherwise abort the whole suite before a single
  # [PASS]/[FAIL] line printed, leaving CI with a bare non-zero exit and no clue
  # which assertion was in flight.
  local out rc
  out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml") && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "prod+ingress render failed: $(head -3 <<< "$out")"

  # Ingress resource created
  assert_contains "Ingress created" "$out" "kind: Ingress"
  assert_contains "Ingress class is nginx" "$out" "ingressClassName: nginx"
  assert_contains "TLS secret configured" "$out" "secretName: langwatch-tls"
  assert_contains "Ingress host set" "$out" "langwatch.example.com"

  # Backend auto-wired to app service
  assert_contains "Backend → lw-app" "$out" "name: ${RELEASE}-app"

  # Service type = ClusterIP (default, not NodePort)
  assert_not_contains "No NodePort" "$out" "type: NodePort"

  # /api/internal is hard-blocked at the edge by default, routed to a
  # no-endpoints blackhole so the private control plane (langy-internal /
  # langy-relay / gateway-internal) is never internet-reachable.
  local ingress_only rc
  ingress_only=$(render_ingress) && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "ingress.yaml did not render: $(head -3 <<< "$ingress_only")"
  assert_contains "Ingress blocks /api/internal path" "$ingress_only" 'path: "/api/internal"'
  assert_contains "Blocked path → blackhole Service" "$ingress_only" "name: ${RELEASE}-blackhole"

  # Exact instead of Prefix would block only the literal path and let every real
  # route (/api/internal/langy/*, /api/internal/gateway/*) through.
  if grep -A1 -F 'path: "/api/internal"' <<< "$ingress_only" | grep -F "pathType: Prefix" >/dev/null; then
    pass "Blocked path is a Prefix match"
  else
    fail "Blocked path must render pathType: Prefix"
  fi

  # Longest-match carries the block; the ordering hedges controllers that rank by
  # list position. `|| true` keeps a non-matching grep from aborting the suite
  # before the diagnostic below can print.
  local blocked_line app_line
  blocked_line=$(grep -nF 'path: "/api/internal"' <<< "$ingress_only" | head -1 | cut -d: -f1 || true)
  app_line=$(grep -nE 'path: "?/"?$' <<< "$ingress_only" | head -1 | cut -d: -f1 || true)
  if [[ -n "$blocked_line" && -n "$app_line" && "$blocked_line" -lt "$app_line" ]]; then
    pass "Blocked path listed before app catch-all"
  else
    fail "Blocked path should precede app catch-all (/api/internal@${blocked_line:-?}, /@${app_line:-?})"
  fi

  # The shipped default topology, whose catch-all is ImplementationSpecific —
  # every other case here overrides ingress.hosts with Prefix.
  local default_hosts
  default_hosts=$(tmpl_only "templates/ingress.yaml" --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" --set ingress.enabled=true) && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "default-hosts ingress did not render"
  assert_contains "Default hosts still block /api/internal" "$default_hosts" 'path: "/api/internal"'
  assert_contains "Default catch-all is ImplementationSpecific" "$default_hosts" "pathType: ImplementationSpecific"

  # Both loops have been narrowed by refactors before (blockedPaths[0], hosts[0]);
  # a single-prefix, single-host suite cannot see either.
  local multi
  multi=$(tmpl_ingress --set-json 'ingress.blockedPaths=["/api/internal","/api/cron"]') && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "multi-prefix ingress did not render"
  assert_contains "Second blocked prefix rendered" "$multi" 'path: "/api/cron"'
  assert_contains "First blocked prefix still rendered" "$multi" 'path: "/api/internal"'
  assert_render_refuses "Nested path on a SECOND host is caught" "would out-match the blackhole" \
    --set-json 'ingress.hosts=[{"host":"a.example.com","http":{"paths":[{"path":"/","pathType":"Prefix"}]}},{"host":"b.example.com","http":{"paths":[{"path":"/api/internal/status","pathType":"Prefix"}]}}]'

  # No selector is what makes the blackhole a dead end.
  local blackhole_svc
  blackhole_svc=$(render_blackhole) && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "blackhole-service.yaml did not render: $(head -3 <<< "$blackhole_svc")"
  assert_contains "Blackhole Service rendered" "$blackhole_svc" "name: ${RELEASE}-blackhole"
  assert_not_contains "Blackhole Service has no selector" "$blackhole_svc" "selector:"

  # A textual label append emits a colliding key twice; kubectl rejects that.
  local dup_labels
  dup_labels=$(render_blackhole --set-json 'ingress.labels={"app.kubernetes.io/component":"custom"}')
  if [[ "$(grep -c "app.kubernetes.io/component: " <<< "$dup_labels")" -eq 1 ]]; then
    pass "Colliding ingress.labels key emitted once"
  else
    fail "ingress.labels collision produced a duplicate mapping key"
  fi

  # Emptying the list must drop the path as well as the Service — a path left
  # pointing at a deleted backend would route nowhere.
  local no_block
  no_block=$(tmpl_ingress --set-json 'ingress.blockedPaths=[]')
  assert_not_contains "blockedPaths=[] drops the block" "$no_block" "${RELEASE}-blackhole"
  assert_not_contains "blockedPaths=[] removes blocked path" "$no_block" 'path: "/api/internal"'

  # Configurations that leave the block rendered but inert are refused outright,
  # by name, rather than shipped looking protected.
  assert_render_refuses "Nested app path under a blocked prefix refuses to render" \
    "would out-match the blackhole" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/internal/status","pathType":"Prefix"},{"path":"/","pathType":"ImplementationSpecific"}]}}]'
  assert_render_refuses "App path equal to a blocked prefix refuses to render" \
    "would out-match the blackhole" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/internal","pathType":"Prefix"}]}}]'
  # Malformed prefixes are REJECTED, not silently normalised. trimSuffix "/"
  # stripped exactly one character, so "/api/internal//" became
  # "/api/internal/" and the guard then compared against a prefix no request
  # path matches — a blackhole rule that blocked nothing while an app rule for
  # /api/internal/status out-matched it.
  assert_render_refuses "Trailing-slash prefix is rejected" \
    "must not end in a slash" \
    --set-json 'ingress.blockedPaths=["/api/internal/"]'
  assert_render_refuses "Repeated-slash prefix is rejected" \
    "empty path segment" \
    --set-json 'ingress.blockedPaths=["/api/internal//"]'
  assert_render_refuses "Whitespace-padded prefix is rejected" \
    "leading or trailing whitespace" \
    --set-json 'ingress.blockedPaths=["/api/internal "]'
  # ingress-nginx ranks regex locations above prefix locations, so a regex app
  # path beats the blackhole outright and segment matching cannot see it.
  assert_render_refuses "Regex ImplementationSpecific path is rejected" \
    "regex metacharacters" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/(.*)","pathType":"ImplementationSpecific"}]}}]'
  # `.` alone is enough: under ImplementationSpecific a controller may treat the
  # value as a regex, where /api/intern.l matches /api/internal.
  assert_render_refuses "Dot-metachar ImplementationSpecific path is rejected" \
    "regex metacharacters" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/intern.l","pathType":"ImplementationSpecific"}]}}]'
  # …but a literal Prefix path containing a dot is legitimate and must render.
  assert_render_succeeds "Literal Prefix path with a dot still renders" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/static/app.js","pathType":"Prefix"}]}}]'
  # default-backend is DEFINED as the handler for a backend with no endpoints,
  # which is exactly how the blackhole blocks — it turns the block into a proxy.
  assert_render_refuses "default-backend annotation is rejected" \
    "default-backend" \
    --set-json 'ingress.annotations={"nginx.ingress.kubernetes.io/default-backend":"svc"}'
  # `http: {paths: []}` used to pass the guard and render an Ingress whose only
  # rules were blackholes — a total outage that applies without error.
  assert_render_refuses "Host with an empty paths list is rejected" \
    "no http.paths" \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[]}}]'
  assert_render_refuses "Prefix without a leading slash is rejected" \
    "must be an absolute path" --set-json 'ingress.blockedPaths=["api/internal"]'
  assert_render_refuses "A bare / prefix is rejected" \
    "would route the whole site to the blackhole" --set-json 'ingress.blockedPaths=["/"]'
  # `--set 'x=[]'` assigns the two-character STRING "[]", which is truthy.
  assert_render_refuses "Non-list blockedPaths is rejected by name" \
    "must be a list" --set 'ingress.blockedPaths=[]'

  # …but matching is on `/`-separated segments: /api/internal-status is a
  # sibling, not nested, and rejecting it would break a legitimate app path.
  # A naive hasPrefix guard passes everything above and fails here.
  local sibling_out
  sibling_out=$(tmpl_ingress \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/internal-status","pathType":"Prefix"},{"path":"/","pathType":"ImplementationSpecific"}]}}]') \
    && rc=0 || rc=$?
  [[ "$rc" -eq 0 ]] || fail "Sibling path /api/internal-status should render (helm exited ${rc})"
  pass "Sibling path outside the blocked prefix still renders"
  if grep -A4 -F "path: /api/internal-status" <<< "$sibling_out" | grep -F "name: ${RELEASE}-app" >/dev/null; then
    pass "Sibling path routed to the app"
  else
    fail "Sibling path /api/internal-status should route to ${RELEASE}-app"
  fi

  # The opt-out drops the guard too, so an operator who knowingly disabled the
  # block is not then blocked from configuring their own paths.
  assert_render_succeeds "blockedPaths=[] disables the guard along with the block" \
    --set-json 'ingress.blockedPaths=[]' \
    --set-json 'ingress.hosts=[{"host":"lw.example.com","http":{"paths":[{"path":"/api/internal/status","pathType":"Prefix"}]}}]'
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: LANGWATCH_ENDPOINT — the app deployment sets its own internal
# platform-API callback URL so post-#3541 images (which boot-validate
# LANGWATCH_ENDPOINT as a required URL) don't crash-loop on chart defaults.
# Regression for #5659.
# ─────────────────────────────────────────────────────────────────────────────
test_langwatch_endpoint() {
  sep; info "Suite: LANGWATCH_ENDPOINT on app deployment (#5659)"

  # Default render: env present, self-referencing localhost on the app port.
  # Assert the value on the LANGWATCH_ENDPOINT line itself — grepping the whole
  # render for "http://localhost:5560" would pass off BASE_HOST / NEXTAUTH_URL*,
  # which render the same value, and miss a wrong LANGWATCH_ENDPOINT value.
  local ep_default
  ep_default=$(tmpl_only "templates/app/deployment.yaml" --set autogen.enabled=true \
    | grep -A1 "name: LANGWATCH_ENDPOINT")
  assert_contains "app sets LANGWATCH_ENDPOINT" "$ep_default" "name: LANGWATCH_ENDPOINT"
  assert_contains "LANGWATCH_ENDPOINT self-references localhost:5560" \
    "$ep_default" "http://localhost:5560"

  # Override via values is honored (on the LANGWATCH_ENDPOINT line).
  local ep_override
  ep_override=$(tmpl_only "templates/app/deployment.yaml" \
    --set autogen.enabled=true \
    --set app.http.langwatchEndpoint=https://collector.example.com \
    | grep -A1 "name: LANGWATCH_ENDPOINT")
  assert_contains "LANGWATCH_ENDPOINT override honored" \
    "$ep_override" "https://collector.example.com"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: NEXTAUTH_URL reaches every process running the app image. It used to be
# set on the app Deployment only, so the workers pod booted into
# "[better-auth] Base URL could not be determined" and had no address to build
# callbacks and redirects from.
# ─────────────────────────────────────────────────────────────────────────────
test_auth_base_url() {
  sep; info "Suite: NEXTAUTH_URL on every app-image workload"

  local public_url="https://langwatch.example.com"

  # Assert on the NEXTAUTH_URL line itself: the whole render carries BASE_HOST
  # with the same value, so a bare grep for the URL would pass with the env var
  # missing entirely.
  local app_url workers_url
  app_url=$(tmpl_only "templates/app/deployment.yaml" \
    --set autogen.enabled=true \
    --set "app.http.publicUrl=${public_url}" \
    | grep -A1 "name: NEXTAUTH_URL$")
  assert_contains "app sets NEXTAUTH_URL" "$app_url" "name: NEXTAUTH_URL"
  assert_contains "app NEXTAUTH_URL is the public URL" "$app_url" "$public_url"

  workers_url=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true \
    --set "app.http.publicUrl=${public_url}" \
    | grep -A1 "name: NEXTAUTH_URL$")
  assert_contains "workers set NEXTAUTH_URL" "$workers_url" "name: NEXTAUTH_URL"
  assert_contains "workers NEXTAUTH_URL is the public URL" \
    "$workers_url" "$public_url"

  # One key per container: a duplicate would leave which value wins up to
  # manifest order rather than to this chart.
  local app_render app_count workers_render workers_count
  app_render=$(tmpl_only "templates/app/deployment.yaml" --set autogen.enabled=true)
  app_count=$(count_matches "$app_render" "name: NEXTAUTH_URL$")
  if [ "$app_count" = "1" ]; then
    pass "app declares NEXTAUTH_URL exactly once"
  else
    fail "app declares NEXTAUTH_URL exactly once: found $app_count"
  fi

  workers_render=$(tmpl_only "templates/workers/deployment.yaml" --set autogen.enabled=true)
  workers_count=$(count_matches "$workers_render" "name: NEXTAUTH_URL$")
  if [ "$workers_count" = "1" ]; then
    pass "workers declare NEXTAUTH_URL exactly once"
  else
    fail "workers declare NEXTAUTH_URL exactly once: found $workers_count"
  fi

  # Falls back to baseHost when only that is set, so an install that never
  # names a separate public URL still agrees with itself.
  local fallback
  fallback=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true \
    --set "app.http.publicUrl=" \
    --set "app.http.baseHost=https://internal.example.com" \
    | grep -A1 "name: NEXTAUTH_URL$")
  assert_contains "NEXTAUTH_URL falls back to baseHost" \
    "$fallback" "https://internal.example.com"

  # And with both values blanked, the template's own literal default answers,
  # so a bare install still boots with a coherent (if local) address.
  local default_fallback
  default_fallback=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true \
    --set "app.http.publicUrl=" \
    --set "app.http.baseHost=" \
    | grep -A1 "name: NEXTAUTH_URL$")
  assert_contains "NEXTAUTH_URL falls back to the localhost default" \
    "$default_fallback" "http://localhost:5560"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: backup metrics gate — CLICKHOUSE_BACKUP_METRICS_ENABLED must follow the
# backup config so the "Backup Reporting Absent" signal cannot silently drift
# from whether backups actually run (PR #5814).
# ─────────────────────────────────────────────────────────────────────────────
# @scenario "the Helm chart enables backup metrics wherever it runs backups"
# @scenario "an operator forces backup metrics for out-of-band backups"
# @scenario "the Helm chart opts out where it knows there are no backups"
test_backup_metrics_gate() {
  sep; info "Suite: CLICKHOUSE_BACKUP_METRICS_ENABLED gate follows backup config"

  local backup_flags="--set autogen.enabled=true --set clickhouse.objectStorage.bucket=b --set clickhouse.objectStorage.region=us-east-1"

  # No backups configured -> the chart opts OUT explicitly. The app defaults to
  # collecting (an unset var must never disarm production monitoring), so the
  # chart has to say "false" to stop the workers querying a table that this
  # deployment does not have.
  local off
  off=$(tmpl_only "templates/workers/deployment.yaml" --set autogen.enabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "default: workers opt out of backup metrics" \
    "$off" "name: CLICKHOUSE_BACKUP_METRICS_ENABLED"
  assert_contains "default: backup metrics value false" "$off" '"false"'

  # Chart-managed backups on -> metrics auto-enabled on the workers (which emit
  # the gauges), so the alert never fires spuriously against a live backup setup.
  local on
  # shellcheck disable=SC2086
  on=$(tmpl_only "templates/workers/deployment.yaml" $backup_flags --set clickhouse.backup.enabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "backup.enabled: workers set backup metrics" \
    "$on" "name: CLICKHOUSE_BACKUP_METRICS_ENABLED"
  assert_contains "backup.enabled: backup metrics value true" "$on" '"true"'

  # Explicit override for out-of-band backups (backups run elsewhere, but we
  # still want the signal).
  local forced
  forced=$(tmpl_only "templates/workers/deployment.yaml" --set autogen.enabled=true \
    --set clickhouse.backup.metricsEnabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "metricsEnabled override: workers set backup metrics" \
    "$forced" "name: CLICKHOUSE_BACKUP_METRICS_ENABLED"
  assert_contains "metricsEnabled override: backup metrics value true" "$forced" '"true"'

  # The app deployment states the same toggle as the workers, from the same helper.
  local app_off app_on app_forced
  app_off=$(tmpl_only "templates/app/deployment.yaml" --set autogen.enabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "default: app opts out of backup metrics" "$app_off" '"false"'
  # shellcheck disable=SC2086
  app_on=$(tmpl_only "templates/app/deployment.yaml" $backup_flags --set clickhouse.backup.enabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "backup.enabled: app sets backup metrics" "$app_on" '"true"'
  app_forced=$(tmpl_only "templates/app/deployment.yaml" --set autogen.enabled=true \
    --set clickhouse.backup.metricsEnabled=true \
    | grep -A1 "name: CLICKHOUSE_BACKUP_METRICS_ENABLED")
  assert_contains "metricsEnabled override: app sets backup metrics" "$app_forced" '"true"'
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: size overlays — verify replica counts and resource sizing
# ─────────────────────────────────────────────────────────────────────────────
# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Component enable flags — Deployment, Service AND PDB must all go
# ─────────────────────────────────────────────────────────────────────────────
# A dropped `{{- end }}` in langwatch_nlp/pdb.yaml would leave a
# PodDisruptionBudget selecting a workload that no longer exists — which blocks
# node drains — with nothing to catch it.
test_component_toggles() {
  sep; info "Suite: component enable flags"

  local on off
  on=$(tmpl --set autogen.enabled=true)
  off=$(tmpl --set autogen.enabled=true \
    --set langwatch_nlp.enabled=false \
    --set app.upstreams.nlp.name=external-nlp)

  # Negative control: without it, an assertion that the object is absent
  # would also pass if the render silently produced nothing at all.
  assert_contains "toggles: nlp Deployment present when enabled" "$on" "${RELEASE}-langwatch-nlp"

  assert_not_contains "toggles: nlp fully removed when disabled" "$off" "name: ${RELEASE}-langwatch-nlp"

  # The app must still render — disabling a component must not take it down.
  assert_contains "toggles: app still renders with nlp disabled" "$off" "${RELEASE}-app"

  test_no_langevals_by_default
  test_old_langevals_values_are_ignored
  test_langevals_note
}

# @scenario "A default install has no langevals object and no address for it"
test_no_langevals_by_default() {
  local out
  out=$(tmpl --set autogen.enabled=true)
  assert_contains "langevals: app renders by default" "$out" "${RELEASE}-app"
  assert_not_contains "langevals: no object by default" "$out" "langevals"
  assert_not_contains "langevals: no address by default" "$out" "LANGEVALS_ENDPOINT"
}

# @scenario "Values written for langevals change no object"
test_old_langevals_values_are_ignored() {
  # autogen off, so two renders of the same values are byte-identical. The stored-objects
  # upgrade fingerprint hashes every value by design, so it is masked.
  local base=(-f "${CHART_DIR}/tests/values-autogen-off.yaml") without with
  without=$(tmpl "${base[@]}") || { fail "langevals: render without old values failed"; return; }
  with=$(tmpl "${base[@]}" -f "${CHART_DIR}/tests/values-old-langevals.yaml") \
    || { fail "langevals: old values do not render :: $(head -3 <<< "$with")"; return; }
  assert_contains "langevals: app renders with old values" "$with" "${RELEASE}-app"
  local mask='s/(fingerprint["=: ]+)[0-9a-f]{64}/\1masked/'
  if [[ "$(sed -E "$mask" <<< "$with")" == "$(sed -E "$mask" <<< "$without")" ]]; then
    pass "langevals: old values render the same objects"
  else
    fail "langevals: old values change the render"
  fi
}

# @scenario "The release notes name langevals only when its values are still set"
test_langevals_note() {
  # helm template leaves NOTES.txt out, so a copy of the chart renders it into a ConfigMap.
  local copy out key note="NOTE: LangWatch runs its evaluators itself"
  copy=$(mktemp -d)
  cp -R "${CHART_DIR}/." "$copy"
  cat > "$copy/templates/notes-probe.yaml" <<'YAML'
apiVersion: v1
kind: ConfigMap
metadata: { name: notes-probe }
data:
  notes: |
    {{- include "langwatch/templates/NOTES.txt" . | nindent 4 }}
YAML
  notes_with() {
    helm template "$RELEASE" "$copy" --show-only templates/notes-probe.yaml --set autogen.enabled=true "$@" 2>&1
  }

  out=$(notes_with) || true
  assert_contains "langevals: default release notes render" "$out" "https://docs.langwatch.ai/self-hosting/"
  assert_not_contains "langevals: no note by default" "$out" "langevals"
  out=$(notes_with -f "${CHART_DIR}/tests/values-old-langevals.yaml") || true
  assert_contains "langevals: note with old values" "$out" "$note"
  for key in langevals.enabled=true images.langevals.tag=3.35.0 app.upstreams.langevals.port=5562; do
    out=$(notes_with --set "$key") || true
    assert_contains "langevals: note with only ${key%%=*}" "$out" "$note"
  done
  rm -rf "$copy"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Langy opt-out — one values key removes the assistant completely
# ─────────────────────────────────────────────────────────────────────────────
# langyagent.chartManaged is the single documented opt-out, and it has to be
# genuinely single. An operator who sets it and still finds the agent's Service,
# its shared secret key, or the rollout flag forced on has been told something
# untrue — and this is the escape hatch we point locked-down clusters at, so a
# leak here is a support call rather than a cosmetic bug.
#
# Worth asserting on all four surfaces rather than the Deployment alone: the
# subchart disappears via a Chart.yaml `condition:`, while the app's and
# workers' references to it are separate `if` guards in the umbrella chart.
# Nothing links them. Each is its own edit, and each can be forgotten on its
# own while the Deployment correctly vanishes and the render stays green.
test_langy_disabled() {
  sep; info "Suite: langy opt-out"

  local on off
  on=$(tmpl --set autogen.enabled=true)
  off=$(tmpl --set autogen.enabled=true -f "${OVERLAYS}/langy-disabled.yaml")

  # Negative controls, and not a formality here: a failed render arrives as an
  # error string (tmpl folds stderr into stdout), and every absence assertion
  # below would pass against it. These are what stop this suite reporting a
  # clean opt-out for a chart that rendered nothing at all.
  assert_contains "langy: agent Deployment present when enabled"  "$on" "name: ${RELEASE}-langyagent"
  assert_contains "langy: agent URL wired when enabled"           "$on" "LANGY_AGENT_URL"
  assert_contains "langy: rollout flag forced when enabled"       "$on" "release_langy_enabled"
  assert_contains "langy: shared secret key present when enabled" "$on" "LANGY_INTERNAL_SECRET"

  # The subchart itself — Deployment, Service, ConfigMap and NetworkPolicy all
  # carry this name, so one assertion covers every object it contributes.
  assert_not_contains "langy: no agent resources when disabled" "$off" "${RELEASE}-langyagent"

  # The umbrella chart's own references, each behind its own guard.
  assert_not_contains "langy: agent URL not wired when disabled"      "$off" "LANGY_AGENT_URL"
  assert_not_contains "langy: rollout flag not forced when disabled"  "$off" "release_langy_enabled"
  assert_not_contains "langy: shared secret key absent when disabled" "$off" "LANGY_INTERNAL_SECRET"

  # Opting out of the assistant must not take anything else with it.
  assert_contains "langy: app still renders when disabled"    "$off" "${RELEASE}-app"
  assert_contains "langy: workers still render when disabled" "$off" "${RELEASE}-workers"
}

test_size_overlays() {
  sep; info "Suite: size overlays"

  # size-minimal: workers enabled (the smoke test exercises them), 1 replica each
  local min_out
  min_out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-minimal.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml")
  assert_contains "minimal: workers deployed" "$min_out" "# Source: langwatch/templates/workers/deployment.yaml"
  # Scoped to the app Deployment: the full render carries six other `replicas: 1`
  # lines (redis, postgres, clickhouse, nlp), so a whole-document
  # grep passes even for size-prod, where the app has two.
  local min_app
  min_app=$(tmpl_only "templates/app/deployment.yaml" --set autogen.enabled=true \
    -f "${OVERLAYS}/size-minimal.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml")
  assert_contains "minimal: app replicas 1" "$min_app" "replicas: 1"

  # size-prod: 2 app replicas, PDB
  local prod_out
  prod_out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml")
  assert_contains "prod: has PodDisruptionBudget" "$prod_out" "kind: PodDisruptionBudget"
  assert_contains "prod: workers deployed" "$prod_out" "# Source: langwatch/templates/workers/deployment.yaml"

  # size-ha: 3 replicas, ClickHouse replicated
  local ha_out
  ha_out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-ha.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml")
  assert_contains "ha: 3 CH replicas" "$ha_out" "replicas: 3"
  assert_contains "ha: Keeper StatefulSet" "$ha_out" "name: ${RELEASE}-clickhouse-keeper"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: pod security hardening — guard the strict-admission posture
#
# Assertions here are scoped PER WORKLOAD via --show-only, never grepped over
# the whole render. A whole-render grep ("is readOnlyRootFilesystem present?")
# passes when one container out of ten has it, and a whole-render count
# ("at least 10 sites") passes when a workload regresses as long as some other
# workload gains a field. Both let the exact regression they name through.
#
# Two workloads deliberately do NOT comply and are listed as exemptions below.
# An exemption is only legitimate if strict-admission.yaml turns that workload
# off, which the last block asserts.
# ─────────────────────────────────────────────────────────────────────────────

# Workloads LangWatch authors and hardens. Every container must carry the full
# posture. Adding a workload to the chart without adding it here fails the
# "no untriaged workloads" check below — that is deliberate.
HARDENED_WORKLOADS=(
  "templates/app/deployment.yaml"
  "templates/workers/deployment.yaml"
  "templates/langwatch_nlp/deployment.yaml"
  "templates/postgresql/statefulset.yaml"
  "templates/redis/statefulset.yaml"
  "charts/gateway/templates/deployment.yaml"
  "charts/clickhouse/templates/statefulset.yaml"
  # The LWQL access-render Job runs the app image to write the access Secret.
  # It reaches the Kubernetes API (like the preflight / stored-objects hooks), so
  # it MUST mount the ServiceAccount token — see TOKEN_MOUNTING_WORKLOADS below.
  # It renders whenever ClickHouse is chart-managed (default), including under
  # strict-admission, so it is a hardened workload (not an exemption, which the
  # strict overlay would have to remove and cannot: the flag that would remove it
  # is the one that keeps the hardened ClickHouse StatefulSet rendering too). On
  # every other axis it is fully hardened: read-only root, non-root uid 1000, all
  # capabilities dropped, seccomp RuntimeDefault, size-bounded emptyDirs.
  "templates/clickhouse/lwql-access-render.yaml"
)

# Hardened workloads that legitimately MOUNT the ServiceAccount token because they
# call the Kubernetes API. For these, the sweep inverts the automount assertion:
# the token must be mounted (automountServiceAccountToken NOT false) rather than
# withheld. This is an honest positive requirement, not a skipped check — the
# render Job cannot write the access Secret without its token, and it must not
# hand-roll a projected token volume (that collides with the platform webhook's
# own, which the helm-azure-identity guard forbids chart-wide), so it auto-mounts.
TOKEN_MOUNTING_WORKLOADS=(
  "templates/clickhouse/lwql-access-render.yaml"
)

# Workloads that render only behind a non-default value. They are as
# operator-facing as the default ones, and the default render cannot see them,
# so each needs its own flag set.
HARDENED_WORKLOADS_GATED=(
  "charts/clickhouse/templates/keeper-statefulset.yaml"
  "charts/clickhouse/templates/backup-cronjobs.yaml"
  "templates/cronjobs/cronjobs.yaml"
  # The pre-roll migration Job runs the app image with the app's own security
  # contexts and never calls the Kubernetes API. It renders only with
  # serializeUpgrades active.
  "templates/app/migrate-pre-roll-job.yaml"
)

CH_FULL_FLAGS=(--set autogen.enabled=true
               --set clickhouse.replicas=3
               --set clickhouse.backup.enabled=true
               --set clickhouse.objectStorage.bucket=test
               --set clickhouse.objectStorage.region=us-east-1)

# values.yaml ships `cronjobs.jobs: {}` as an operator extension point, so the
# template renders nothing by default. Populate one so it is actually exercised.
CRONJOB_FLAGS=(--set autogen.enabled=true
               --set cronjobs.jobs.probe.enabled=true
               --set "cronjobs.jobs.probe.schedule=0 0 * * *"
               --set cronjobs.jobs.probe.endpoint=/api/cron/probe)

# Workloads that cannot comply, each with the reason and the values key that
# removes it. strict-admission.yaml must set every one of these to false.
EXEMPT_WORKLOADS=(
  # Upstream subchart we do not control: no readOnlyRootFilesystem, no seccomp,
  # no limits on the config-reload sidecar.
  "charts/prometheus/templates/deploy.yaml:prometheus.chartManaged"
  # Root by design: the manager needs CHOWN/DAC_OVERRIDE/FOWNER/SETUID/SETGID
  # to hand each worker a distinct UID. Forcing it non-root re-opens
  # cross-worker credential theft (ADR-033).
  "charts/langyagent/templates/deployment.yaml:langyagent.chartManaged"
  # Runs kubectl against Secrets, so it needs its token and a writable root for
  # kubectl's discovery cache. Only renders on the operator-owned-Secret path.
  "charts/clickhouse/templates/preflight-secrets-job.yaml:clickhouse.preflight.enabled"
  # Same shape: the upgrade hooks scale the workers Deployment through the
  # Kubernetes API, so they need their token and a writable root. Only render
  # in local-filesystem stored-objects mode, which a strict cluster should not
  # be running anyway: that mode shares one ReadWriteOnce volume between the
  # app and the workers and is the documented hobby tier. Use app.dataplane.
  "templates/app/stored-objects-serialize-upgrade.yaml:app.storedObjects.localFilesystem.serializeUpgrades"
)

# Every emptyDir in the rendered manifest must declare a sizeLimit: they are
# backed by node ephemeral storage, so an unbounded one lets a single looping
# pod evict its neighbours. Counts, not presence — these templates carry
# several, and a presence check passes while any one of them loses its bound.
assert_every_emptydir_bounded() {
  local label="$1" manifest="$2" dirs bounded
  # Counting `emptyDir:` and `sizeLimit:` separately across the whole document
  # was wrong twice over: an unrelated `sizeLimit:` elsewhere in the manifest
  # balanced an unbounded emptyDir, and — worse — zero matches satisfied
  # `dirs == bounded` and reported "all 0 emptyDir(s) size-bounded". A failed
  # render (which reaches here as an error string, because tmpl_only folds
  # stderr into stdout) therefore passed. The assertion could not fail.
  #
  # Now: pair each emptyDir with the line that follows it, and refuse to pass
  # on an empty set.
  dirs=$(count_matches "$manifest" "^[[:space:]]*emptyDir:")
  bounded=$(printf '%s\n' "$manifest" \
    | grep -A1 -E '^[[:space:]]*emptyDir:[[:space:]]*$' \
    | grep -c -E '^[[:space:]]*sizeLimit:' || true)

  if (( dirs == 0 )); then
    fail "hardening: $label — no emptyDir found; the render probably failed"
  elif (( dirs == bounded )); then
    pass "hardening: $label — all $dirs emptyDir(s) size-bounded"
  else
    fail "hardening: $label — $bounded of $dirs emptyDir(s) size-bounded"
  fi
}

# Assert one workload template carries the full hardened posture on EVERY
# container of EVERY pod spec it renders. Extra helm flags may follow the
# template path (some workloads only render when a feature is on).
#
# This reads fields off each container OBJECT via charts/lib/pod-security-report.rb.
# Counting matches across the rendered text does not work: a template with three
# pod specs keeps its totals unchanged when a field moves from a container up to
# the pod level (where Kubernetes ignores it), so a counting assertion reports
# full coverage while containers run unhardened. Presence greps are worse again —
# one hit anywhere satisfies them for the whole document.
assert_workload_hardened() {
  local tpl="$1"; shift
  # Workloads that call the Kubernetes API must mount the token; for them the
  # automount assertion is inverted (mounted, not withheld). See
  # TOKEN_MOUNTING_WORKLOADS.
  local needs_token=0 w
  for w in "${TOKEN_MOUNTING_WORKLOADS[@]}"; do
    [[ "$w" == "$tpl" ]] && needs_token=1
  done
  local out report
  out=$(tmpl_only "$tpl" "$@") || {
    fail "hardening: could not render $tpl"; return
  }
  report=$(ruby "${CHART_DIR}/../lib/pod-security-report.rb" <<< "$out") || {
    fail "hardening[$tpl]: could not parse the rendered manifest"; return
  }
  if [[ -z "$report" ]]; then
    fail "hardening[$tpl]: rendered no containers"; return
  fi

  local id cname ro ape nonroot podnonroot caps seccomp automount res
  local missing failures=0 containers=0
  while IFS='|' read -r id cname ro ape nonroot podnonroot caps seccomp automount res; do
    [[ -z "$id" ]] && continue
    containers=$((containers + 1))
    missing=""
    (( ro == 1 ))         || missing+=" readOnlyRootFilesystem:true"
    (( ape == 1 ))        || missing+=" allowPrivilegeEscalation:false"
    (( caps == 1 ))       || missing+=" capabilities.drop:[ALL]"
    (( res == 1 ))        || missing+=" resources.requests+limits(cpu,memory)"
    # runAsNonRoot is required at BOTH levels. Kubernetes inherits the pod-level
    # value, but some Gatekeeper constraints read the container field directly
    # and deny a pod that carries it only on the pod.
    (( nonroot == 1 ))    || missing+=" container.runAsNonRoot:true"
    (( podnonroot == 1 )) || missing+=" pod.runAsNonRoot:true"
    (( seccomp == 1 ))    || missing+=" pod.seccompProfile:RuntimeDefault"
    if (( needs_token == 1 )); then
      # Inverted: this workload calls the K8s API, so the token MUST be mounted
      # (automount != false). Withholding it would break the write, not harden it.
      (( automount == 0 )) || missing+=" pod.automountServiceAccountToken:true (workload calls the K8s API)"
    else
      (( automount == 1 )) || missing+=" pod.automountServiceAccountToken:false"
    fi
    if [[ -n "$missing" ]]; then
      fail "hardening[$tpl]: ${id} container '${cname}' missing:${missing}"
      failures=$((failures + 1))
    fi
  done <<< "$report"

  if (( failures == 0 )); then
    pass "hardening[$tpl]: all $containers container(s) fully hardened"
  fi

  assert_not_contains "hardening[$tpl]: not privileged" "$out" "privileged: true"
}

test_pod_security() {
  sep; info "Suite: pod security hardening"

  local tpl
  for tpl in "${HARDENED_WORKLOADS[@]}"; do
    assert_workload_hardened "$tpl" --set autogen.enabled=true
  done

  # Keeper, the backup/restore Jobs and the cron pods render only when a
  # non-default value switches them on, so the default pass above never sees
  # them. That blind spot is not theoretical: the cronjobs template shipped
  # unrenderable because nothing in the repo ever rendered it.
  for tpl in "${HARDENED_WORKLOADS_GATED[@]}"; do
    case "$tpl" in
      templates/cronjobs/*) assert_workload_hardened "$tpl" "${CRONJOB_FLAGS[@]}" ;;
      templates/app/migrate-pre-roll-job.yaml)
        assert_workload_hardened "$tpl" --set autogen.enabled=true \
          --set app.storedObjects.localFilesystem.serializeUpgrades=true ;;
      *)                    assert_workload_hardened "$tpl" "${CH_FULL_FLAGS[@]}" ;;
    esac
  done

  # The hardened posture must also survive the overlays operators actually
  # install — strict-admission most of all, since it is what the docs tell a
  # locked-down cluster to apply. A per-component securityContext override in an
  # overlay now MERGES over the defaults, so an overlay could relax a control
  # without the default render noticing.
  for tpl in "${HARDENED_WORKLOADS[@]}"; do
    assert_workload_hardened "$tpl" --set autogen.enabled=true \
      -f "${OVERLAYS}/strict-admission.yaml"
  done

  # The backup Jobs talk to S3, so they must carry the chart's ServiceAccount
  # rather than falling through to the namespace default, which would miss an
  # IRSA annotation set on the chart SA. Assert the VALUE: the key alone is
  # satisfied by `serviceAccountName: default`, which is the bug.
  local backup_out
  backup_out=$(tmpl_only "charts/clickhouse/templates/backup-cronjobs.yaml" "${CH_FULL_FLAGS[@]}")
  assert_contains "hardening: backup Jobs use the chart ServiceAccount" "$backup_out" \
    "serviceAccountName: ${RELEASE}-clickhouse"

  # Scratch volumes are bounded so a pod in an error loop is evicted on its own
  # quota instead of filling the node's ephemeral storage. Compare counts, not
  # presence: these templates carry several emptyDirs and a presence check is
  # satisfied while any one of them silently loses its bound.
  local ch_sts
  ch_sts=$(tmpl_only "charts/clickhouse/templates/statefulset.yaml" "${CH_FULL_FLAGS[@]}")
  assert_every_emptydir_bounded "clickhouse statefulset" "$ch_sts"
  assert_every_emptydir_bounded "backup Jobs" "$backup_out"
  assert_every_emptydir_bounded "keeper" \
    "$(tmpl_only "charts/clickhouse/templates/keeper-statefulset.yaml" "${CH_FULL_FLAGS[@]}")"
  assert_every_emptydir_bounded "postgresql" \
    "$(tmpl_only "templates/postgresql/statefulset.yaml" --set autogen.enabled=true)"
  assert_every_emptydir_bounded "redis" \
    "$(tmpl_only "templates/redis/statefulset.yaml" --set autogen.enabled=true)"

  local def
  def=$(tmpl --set autogen.enabled=true)

  # ClickHouse pins its image uid explicitly rather than relying on the USER
  # directive, so MustRunAs policies that read the pod spec accept it.
  local ch
  ch=$(tmpl_only "charts/clickhouse/templates/statefulset.yaml" --set autogen.enabled=true)
  assert_contains "hardening: clickhouse pins uid 101" "$ch" "runAsUser: 101"

  # The app moved off Next.js; the dead permissions init container stays gone.
  assert_not_contains "hardening: no dead next.js init container" "$def" "fix-nextjs-permissions"

  # A per-component securityContext override layers onto the hardened global
  # default rather than replacing it: the overridden key takes the operator's
  # value, every other key keeps its default. Checked at both pod and container
  # level, since each has its own merge site.
  local pod_override cont_override
  pod_override=$(tmpl_only "templates/app/deployment.yaml" \
    --set autogen.enabled=true --set app.podSecurityContext.fsGroup=2000)
  assert_contains "override: fsGroup applied"            "$pod_override" "fsGroup: 2000"
  assert_contains "override: keeps runAsNonRoot default" "$pod_override" "runAsNonRoot: true"
  assert_contains "override: keeps seccomp default"      "$pod_override" "type: RuntimeDefault"

  cont_override=$(tmpl_only "templates/app/deployment.yaml" \
    --set autogen.enabled=true --set app.containerSecurityContext.readOnlyRootFilesystem=false)
  assert_contains "override: readOnlyRootFilesystem applied"    "$cont_override" "readOnlyRootFilesystem: false"
  assert_contains "override: keeps allowPrivilegeEscalation"    "$cont_override" "allowPrivilegeEscalation: false"
  assert_contains "override: keeps dropped capabilities"        "$cont_override" "- ALL"

  # No workload may exist that is neither hardened nor a recorded exemption.
  #
  # The triage set is the UNION of the default render and every feature-gated
  # render, because a workload that is off by default is exactly where an
  # unhardened one hides — reading the default render alone is how the cronjobs
  # template stayed untriaged and unrenderable. LC_ALL=C pins byte ordering so
  # `comm`'s sorted-input contract holds regardless of runner locale; comm does
  # not warn when it is violated, it just returns the wrong answer.
  local rendered expected found all_renders
  all_renders=$(
    printf '%s\n' "$def"
    tmpl "${CH_FULL_FLAGS[@]}"
    tmpl "${CRONJOB_FLAGS[@]}"
    tmpl --set autogen.enabled=true --set clickhouse.preflight.enabled=true \
      --set clickhouse.autogen.enabled=false --set clickhouse.auth.existingSecret=ch-secret 2>/dev/null || true
  )
  rendered=$(awk '/^# Source:/{src=$3} /^kind: (Deployment|StatefulSet|CronJob|Job)$/{print src}' <<< "$all_renders" \
    | sed 's|^langwatch/||' | LC_ALL=C sort -u)
  expected=$(printf '%s\n' "${HARDENED_WORKLOADS[@]}" "${HARDENED_WORKLOADS_GATED[@]}" \
    "${EXEMPT_WORKLOADS[@]%%:*}" | LC_ALL=C sort -u)
  found=$(LC_ALL=C comm -23 <(printf '%s\n' "$rendered") <(printf '%s\n' "$expected") || true)
  if [[ -z "$found" ]]; then
    pass "hardening: no untriaged workloads across default + feature-gated renders"
  else
    fail "hardening: workload(s) neither hardened nor exempt: $(tr '\n' ' ' <<< "$found")"
  fi

  # strict-admission overlay must remove every exempt workload, and the
  # gateway HPA. Asserted against the workload's own template source, so an
  # unrelated resource keeping the same string cannot mask a failure.
  local strict entry
  strict=$(tmpl --set autogen.enabled=true -f "${OVERLAYS}/strict-admission.yaml")
  # tmpl folds stderr into its output, so a failed render is a string that
  # happens to contain none of the needles below — every assert_not_contains
  # would pass on a broken overlay. Confirm we are looking at a real manifest
  # before drawing conclusions from what is missing from it.
  assert_contains "strict-admission: overlay renders a manifest" "$strict" "kind: Deployment"
  for entry in "${EXEMPT_WORKLOADS[@]}"; do
    assert_not_contains "strict-admission: ${entry##*:} off" "$strict" "# Source: langwatch/${entry%%:*}"
  done
  assert_not_contains "strict-admission: gateway HPA off" "$strict" "# Source: langwatch/charts/gateway/templates/hpa.yaml"

  # app metrics: prove the overlay actually suppresses the scrape annotation.
  # Asserting its absence against a default render is vacuous — the annotation
  # is off by chart default, so it is absent whether or not the overlay works.
  #
  # The overlay's job is to win over a BASE VALUES FILE that turned metrics on,
  # so the baseline has to come from `-f` too: `--set` outranks every `-f`
  # regardless of order, so a --set baseline could never be overridden and the
  # test would fail against a perfectly good overlay.
  # Registered for cleanup rather than removed inline: fail() exits, so a
  # trailing rm never runs on the failure path and each red CI run would leak
  # a temp file. (A `trap ... RETURN` here would be worse — it is global, so it
  # fires on every later function return, where this local is gone and `set -u`
  # makes that fatal.)
  local metrics_base
  metrics_base=$(mktemp)
  TMP_FILES+=("$metrics_base")
  cat > "$metrics_base" <<'YAML'
app:
  telemetry:
    metrics:
      enabled: true
      apiKey:
        value: test-key
YAML
  local metrics_on metrics_off
  metrics_on=$(tmpl --set autogen.enabled=true -f "$metrics_base")
  assert_contains "baseline: app metrics scrape present when enabled" "$metrics_on" "prometheus.io/scrape"
  metrics_off=$(tmpl --set autogen.enabled=true -f "$metrics_base" -f "${OVERLAYS}/strict-admission.yaml")
  assert_contains "strict-admission: metrics render produced a manifest" "$metrics_off" "kind: Deployment"
  assert_not_contains "strict-admission: app metrics scrape off" "$metrics_off" "prometheus.io/scrape"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: infrastructure overlays — verify external DB wiring
# ─────────────────────────────────────────────────────────────────────────────
# @scenario "The application self-provisions the LangWatchQL access model on every deployment"
# @scenario "A ClickHouse mode transition rolls the application automatically"
test_infra_overlays() {
  sep; info "Suite: infrastructure overlays"

  # clickhouse-external: no CH StatefulSet, CLICKHOUSE_URL from external
  local ch_ext
  ch_ext=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${OVERLAYS}/clickhouse-external.yaml")
  assert_not_contains "ext-ch: no CH StatefulSet" "$ch_ext" "clickhouse-serverless/templates"
  assert_contains "ext-ch: CLICKHOUSE_URL env" "$ch_ext" "name: CLICKHOUSE_URL"
  # Issue #8258: the app always self-provisions the LWQL access model, on
  # every posture — no chart-rendered DDL switch exists any more.
  assert_not_contains "ext-ch: no LWQL_SELF_PROVISION env anywhere" "$ch_ext" "name: LWQL_SELF_PROVISION"
  assert_contains "ext-ch: app still wired with LWQL query password" "$ch_ext" "name: LWQL_CLICKHOUSE_PASSWORD"

  # postgres-external: DATABASE_URL from secret
  local pg_ext
  pg_ext=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${OVERLAYS}/postgres-external.yaml")
  assert_contains "ext-pg: DATABASE_URL from secretKeyRef" "$pg_ext" "name: langwatch-db"

  # redis-external: REDIS_URL from secret
  local redis_ext
  redis_ext=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${OVERLAYS}/redis-external.yaml")
  assert_contains "ext-redis: REDIS_URL from secretKeyRef" "$redis_ext" "name: langwatch-redis"

  # clickhouse-replicated: Keeper StatefulSet + 3 replicas
  local ch_repl
  ch_repl=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${OVERLAYS}/clickhouse-replicated.yaml")
  assert_contains "repl-ch: Keeper created" "$ch_repl" "name: ${RELEASE}-clickhouse-keeper"
  assert_contains "repl-ch: CLICKHOUSE_CLUSTER env" "$ch_repl" "name: CLICKHOUSE_CLUSTER"

  # Issue #8258: the app self-provisions the LWQL access model on every
  # posture, chart-managed ClickHouse included — so LWQL_SELF_PROVISION never
  # renders anywhere, and the query password is always wired.
  assert_not_contains "repl-ch: no LWQL_SELF_PROVISION env" "$ch_repl" "name: LWQL_SELF_PROVISION"

  # ...same at replicas=1 (chart-managed at any replica count).
  local ch_single
  ch_single=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml")
  assert_not_contains "single-ch: no LWQL_SELF_PROVISION env" "$ch_single" "name: LWQL_SELF_PROVISION"

  # The app still gets the query-time LWQL password on the chart-managed path:
  # it authenticates as langwatch_lwql regardless of ClickHouse posture.
  assert_contains "chart-managed: app still wired with LWQL query password" \
    "$ch_single" "name: LWQL_CLICKHOUSE_PASSWORD"

  # No chart template renders any part of the access model any more.
  assert_not_contains "chart-managed: no CLICKHOUSE_LWQL_* config rendered" \
    "$ch_single" "CLICKHOUSE_LWQL_"

  # Mode transition: app Deployment env differs between replicas=1 and replicas=3
  if grep -q "name: CLICKHOUSE_CLUSTER" <<< "$ch_repl" && ! grep -q "name: CLICKHOUSE_CLUSTER" <<< "$ch_single"; then
    pass "mode-transition: app pod template differs between replicas=1 and replicas=3"
  else
    fail "mode-transition: CLICKHOUSE_CLUSTER env presence did not differ"
  fi

  # NOTES no longer warn about skipped LWQL at replicas>1
  if ! grep -q "chart did NOT wire LangWatchQL" <<< "$ch_repl"; then
    pass "repl-ch: NOTES does not warn about skipped LWQL"
  else
    fail "repl-ch: NOTES still contains old LWQL-skip warning"
  fi

  # local-images: pullPolicy Never
  local local_img
  local_img=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    -f "${OVERLAYS}/local-images.yaml")
  assert_contains "local-images: pullPolicy Never" "$local_img" "imagePullPolicy: Never"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: overlay stacking — later overlays override earlier ones
# ─────────────────────────────────────────────────────────────────────────────
test_overlay_stacking() {
  sep; info "Suite: overlay stacking (last -f wins)"

  # size-dev sets 1 replica, then we override to 3 via --set. Multi-replica
  # also disables localFilesystem (validation refuses local-FS + replicas>1
  # because pods don't share filesystems — operators should use app.dataplane).
  local out
  out=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    --set app.replicaCount=3 \
    --set app.storedObjects.localFilesystem.enabled=false)
  assert_contains "stacking: --set overrides overlay" "$out" "replicas: 3"

  # size-dev + access-nodeport, then access-ingress overrides
  local stacked
  stacked=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml")
  assert_contains "stacking: ingress overrides nodeport" "$stacked" "kind: Ingress"

  # Regression for Sergio's P1 #3: when dataplane is enabled, the local-FS PVC
  # MUST NOT render even though localFilesystem.enabled defaults to true.
  # Pre-fix this combo would have created an RWO PVC and mounted it into all
  # three replicas.
  local dp
  dp=$(tmpl --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    --set app.replicaCount=3 \
    --set app.dataplane.enabled=true \
    --set app.dataplane.provider=awsS3 \
    --set app.dataplane.providers.awsS3.bucket=test-bucket)
  if grep -qF "stored-objects" <<< "$dp" && grep -qF "kind: PersistentVolumeClaim" <<< "$dp"; then
    # The PVC string appears — check it's NOT the stored-objects PVC
    # (other PVCs in the chart are fine; only the stored-objects one is RWO).
    if grep -B1 "name: ${RELEASE}-stored-objects" <<< "$dp" | grep -F "kind: PersistentVolumeClaim" >/dev/null; then
      fail "dataplane gates local-FS PVC: PVC should NOT render with dataplane.enabled=true"
    else
      pass "dataplane gates local-FS PVC: no stored-objects PVC with dataplane on"
    fi
  else
    pass "dataplane gates local-FS PVC: no stored-objects PVC with dataplane on"
  fi
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: workers liveness probe
#
# The worker probes must target the UNAUTHENTICATED /healthz path and carry no
# credentials. Probing /metrics instead crash-loops the pod in two independent
# ways, and both are default-ish configurations:
#
#   1. Stock install — app.telemetry.metrics.enabled is false, so
#      METRICS_API_KEY is never emitted, so the process mounts no scrape door
#      and /metrics answers 404.
#   2. secretKeyRef install — a kubelet httpGet probe cannot read a Secret, so
#      no rendered Authorization header can carry the key and the probe gets 401.
#
# Baking the token into the podspec as a plain httpHeader is not a fix either:
# it copies a secret into an object readable by anyone with `get deploy`, and
# it still cannot cover case 1. See specs/server/worker-liveness-probe.feature.
# ─────────────────────────────────────────────────────────────────────────────
test_workers_probes() {
  sep; info "Suite: workers liveness probe"

  local workers_only
  workers_only=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true --set workers.enabled=true)

  assert_contains "workers probe path is /healthz" "$workers_only" "path: /healthz"
  assert_not_contains "workers probe never targets /metrics" \
    "$workers_only" "path: /metrics"
  # Both probes, not just one — a startupProbe that passes while livenessProbe
  # 500s still crash-loops the pod after startup.
  local healthz_count
  healthz_count=$(count_matches "$workers_only" "path: /healthz")
  assert_eq "both startup and liveness probes use /healthz" "$healthz_count" "2"

  # With a plain-value key configured the podspec must STILL carry no probe
  # credentials — the token belongs in the env var (from the Secret), never in
  # a probe header.
  local with_key
  with_key=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true --set workers.enabled=true \
    --set app.telemetry.metrics.enabled=true \
    --set app.telemetry.metrics.apiKey.value=probe-should-not-carry-this)
  assert_not_contains "probes carry no httpHeaders when a key is set" \
    "$with_key" "httpHeaders"
  # The key still reaches the container as env (that is how the worker gates
  # /metrics) — assert it is present there so this test can't pass by the key
  # silently not being wired at all.
  assert_contains "metrics key still reaches the container env" \
    "$with_key" "probe-should-not-carry-this"

  # The secretKeyRef path renders the env from the Secret and, again, no header.
  local with_secret_ref
  with_secret_ref=$(tmpl_only "templates/workers/deployment.yaml" \
    --set autogen.enabled=true --set workers.enabled=true \
    --set app.telemetry.metrics.enabled=true \
    --set app.telemetry.metrics.apiKey.secretKeyRef.name=metrics-secret \
    --set app.telemetry.metrics.apiKey.secretKeyRef.key=apiKey)
  assert_contains "secretKeyRef key reaches the container env" \
    "$with_secret_ref" "name: metrics-secret"
  assert_not_contains "probes carry no httpHeaders under secretKeyRef" \
    "$with_secret_ref" "httpHeaders"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — deploy size-dev + nodeport and verify live resources
# ─────────────────────────────────────────────────────────────────────────────
test_install_dev_nodeport() {
  sep; info "Suite: install size-dev + access-nodeport"

  helm_install \
    --set autogen.enabled=true \
    -f "${OVERLAYS}/size-dev.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml"
  pass "helm install (dev + nodeport)"

  # Verify service type
  local svc_type
  svc_type=$(kc get svc "${RELEASE}-app" -o jsonpath='{.spec.type}')
  assert_eq "App service type is NodePort" "$svc_type" "NodePort"

  # Verify NodePort value
  local node_port
  node_port=$(kc get svc "${RELEASE}-app" -o jsonpath='{.spec.ports[0].nodePort}')
  assert_eq "App NodePort is 30560" "$node_port" "30560"

  # Verify ClickHouse pod is running
  wait_ch_ready "${RELEASE}-clickhouse-0"
  pass "ClickHouse-0 ready"

  # Verify PostgreSQL is up
  wait_pod_ready "app.kubernetes.io/component=postgresql" 120
  pass "PostgreSQL ready"

  # Verify Redis is up
  wait_pod_ready "app.kubernetes.io/component=redis" 120
  pass "Redis ready"

  helm_uninstall
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — deploy size-minimal and verify minimal resources
# ─────────────────────────────────────────────────────────────────────────────
test_install_minimal() {
  sep; info "Suite: install size-minimal + access-nodeport"

  helm_install \
    --set autogen.enabled=true \
    -f "${OVERLAYS}/size-minimal.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml"
  pass "helm install (minimal + nodeport)"

  # values-e2e.yaml sets workers.enabled=false: the worker runs as a sidecar in
  # each app pod (it runs the upgrade the app waits on), with no Deployment of its own.
  if kc get deployment "${RELEASE}-workers" &>/dev/null; then
    fail "a Workers Deployment exists although workers.enabled=false"
  else
    pass "no Workers Deployment (workers.enabled=false)"
  fi
  local app_containers
  app_containers=$(kc get deployment "${RELEASE}-app" -o jsonpath='{.spec.template.spec.containers[*].name}')
  if [[ " ${app_containers} " == *" ${RELEASE}-workers "* ]]; then
    pass "the app pod carries the worker sidecar"
  else
    fail "the app pod has no worker sidecar (containers: ${app_containers})"
  fi

  # ClickHouse should be a single pod
  local ch_replicas
  ch_replicas=$(kc get statefulset "${RELEASE}-clickhouse" -o jsonpath='{.spec.replicas}')
  assert_eq "ClickHouse replicas = 1" "$ch_replicas" "1"

  # No Keeper (single node)
  if kc get statefulset "${RELEASE}-clickhouse-keeper" &>/dev/null; then
    fail "Keeper should not exist in size-minimal (single node)"
  else
    pass "No Keeper (single node)"
  fi

  helm_uninstall
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — deploy size-prod + ingress and verify resources
# ─────────────────────────────────────────────────────────────────────────────
test_install_prod_ingress() {
  sep; info "Suite: install size-prod + access-ingress"

  # values-e2e.yaml sets replicaCount=0 for app/workers (no private images in CI).
  # Re-enable workers as a Deployment (0 replicas) to verify the resource is created.
  helm_install \
    --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml" \
    --set workers.enabled=true \
    --set workers.replicaCount=0
  pass "helm install (prod + ingress)"

  # Service type = ClusterIP
  local svc_type
  svc_type=$(kc get svc "${RELEASE}-app" -o jsonpath='{.spec.type}')
  assert_eq "App service type is ClusterIP" "$svc_type" "ClusterIP"

  # Ingress exists
  kc get ingress "${RELEASE}-ingress" &>/dev/null \
    && pass "Ingress ${RELEASE}-ingress exists" \
    || fail "Ingress ${RELEASE}-ingress missing"

  # Ingress has TLS
  local tls_secret
  tls_secret=$(kc get ingress "${RELEASE}-ingress" \
    -o jsonpath='{.spec.tls[0].secretName}')
  assert_eq "Ingress TLS secret" "$tls_secret" "langwatch-tls"

  # Ingress backend auto-wired. Select the app's catch-all path by VALUE, not by
  # index: ingress.blockedPaths emits /api/internal first, so paths[0] is the
  # blackhole Service, not the app.
  local backend_svc
  backend_svc=$(kc get ingress "${RELEASE}-ingress" \
    -o jsonpath='{.spec.rules[0].http.paths[?(@.path=="/")].backend.service.name}')
  assert_eq "Ingress backend → app" "$backend_svc" "${RELEASE}-app"

  # …and the blocked control-plane prefix really is wired to the no-endpoints
  # blackhole in a live cluster, not just in the rendered template.
  local blocked_svc
  blocked_svc=$(kc get ingress "${RELEASE}-ingress" \
    -o jsonpath='{.spec.rules[0].http.paths[?(@.path=="/api/internal")].backend.service.name}')
  assert_eq "Ingress /api/internal → blackhole" "$blocked_svc" "${RELEASE}-blackhole"

  # The blackhole Service must actually EXIST and be selector-less — that is what
  # makes the block a dead end rather than a route to something live.
  #
  # Asserting on Endpoints instead would be unfalsifiable: a selector-less
  # Service never gets an Endpoints object, so `kc get endpoints` returns
  # NotFound, and an assertion that swallows the error and compares "" to ""
  # also passes when the Service is missing, renamed, or has grown a selector
  # (this suite runs app.replicaCount: 0, so a selector would match no pods and
  # still produce no subsets). Assert the property directly instead.
  kc get svc "${RELEASE}-blackhole" &>/dev/null \
    && pass "Blackhole Service exists" \
    || fail "Blackhole Service ${RELEASE}-blackhole not created"
  local blackhole_selector
  blackhole_selector=$(kc get svc "${RELEASE}-blackhole" -o jsonpath='{.spec.selector}')
  assert_eq "Blackhole Service is selector-less" "$blackhole_selector" ""

  # Workers Deployment created (0 replicas, but resource exists)
  kc get deployment "${RELEASE}-workers" &>/dev/null \
    && pass "Workers Deployment exists" \
    || fail "Workers Deployment missing"

  helm_uninstall
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — external ClickHouse overlay
# ─────────────────────────────────────────────────────────────────────────────
test_install_external_ch() {
  sep; info "Suite: install with clickhouse-external overlay"

  # clickhouse-external overlay must come AFTER values-e2e.yaml (which sets chartManaged=true)
  helm_install \
    --set autogen.enabled=true \
    -f "${OVERLAYS}/size-prod.yaml" \
    -f "${OVERLAYS}/access-ingress.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml" \
    -f "${OVERLAYS}/clickhouse-external.yaml"
  pass "helm install (prod + external CH)"

  # No ClickHouse StatefulSet
  if kc get statefulset "${RELEASE}-clickhouse" &>/dev/null; then
    fail "ClickHouse StatefulSet should not exist (external mode)"
  else
    pass "No ClickHouse StatefulSet (external)"
  fi

  # CLICKHOUSE_URL env set on app deployment
  local ch_url
  ch_url=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].value}')
  assert_contains "CLICKHOUSE_URL has external host" "$ch_url" "my-clickhouse"

  helm_uninstall
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — profile values-local.yaml
# ─────────────────────────────────────────────────────────────────────────────
test_install_profile_local() {
  sep; info "Suite: install profile values-local.yaml"

  helm_install -f "${CHART_DIR}/examples/values-local.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml"
  pass "helm install (values-local.yaml)"

  # NodePort
  local svc_type
  svc_type=$(kc get svc "${RELEASE}-app" -o jsonpath='{.spec.type}')
  assert_eq "Local profile: NodePort" "$svc_type" "NodePort"

  # ClickHouse running
  wait_ch_ready "${RELEASE}-clickhouse-0" 120
  pass "Local profile: ClickHouse ready"

  helm_uninstall
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Install — redis-valkey overlay boots and answers with auth on
# ─────────────────────────────────────────────────────────────────────────────
# @scenario "The Valkey overlay boots and answers with auth on in a real cluster"
test_install_redis_valkey() {
  sep; info "Suite: install size-minimal + redis-valkey (auth on)"

  # values-e2e.yaml turns Redis auth off; switch it back on so the chart's own
  # probes (REDISCLI_AUTH) are what must pass for the pod to become Ready.
  helm_install \
    --set autogen.enabled=true \
    -f "${OVERLAYS}/size-minimal.yaml" \
    -f "${OVERLAYS}/access-nodeport.yaml" \
    -f "${CHART_DIR}/tests/values-e2e.yaml" \
    -f "${OVERLAYS}/redis-valkey.yaml" \
    --set redis.auth.enabled=true
  pass "helm install (minimal + redis-valkey, auth on)"

  wait_pod_ready "app.kubernetes.io/component=redis" 120
  pass "Valkey pod ready (probes pass with auth on)"

  local pod image
  pod=$(kc get pod -l "app.kubernetes.io/component=redis" \
    -o jsonpath='{.items[0].metadata.name}')
  image=$(kc get pod "$pod" -o jsonpath='{.spec.containers[?(@.name=="redis")].image}')
  assert_eq "Redis container runs the Valkey image" "$image" "valkey/valkey:9.1"

  local pong val
  pong=$(kc exec "$pod" -- sh -c 'REDISCLI_AUTH=$REDIS_PASSWORD redis-cli ping')
  assert_eq "Valkey PING with auth -> PONG" "$pong" "PONG"
  kc exec "$pod" -- sh -c 'REDISCLI_AUTH=$REDIS_PASSWORD redis-cli SET e2e:valkey hello' > /dev/null
  val=$(kc exec "$pod" -- sh -c 'REDISCLI_AUTH=$REDIS_PASSWORD redis-cli GET e2e:valkey')
  assert_eq "Valkey SET/GET with auth roundtrip" "$val" "hello"

  helm_uninstall
}

# ─── Image loading ────────────────────────────────────────────────────────────
load_images() {
  sep; info "Building and loading images for install tests"

  local ch_image="langwatch/clickhouse-serverless:next"
  local ch_dir="${CHART_DIR}/../../infra/clickhouse-serverless"

  if ! docker image inspect "$ch_image" &>/dev/null 2>&1; then
    if [[ -f "$ch_dir/Dockerfile" ]]; then
      info "Building ClickHouse image: $ch_image"
      docker build -t "$ch_image" "$ch_dir"
    fi
  fi

  if docker image inspect "$ch_image" &>/dev/null 2>&1; then
    info "Loading $ch_image into Kind"
    kind load docker-image "$ch_image" --name "$CLUSTER_NAME"
  fi

  # The values-local.yaml profile (examples/values-local.yaml:16) pins
  # images.app: { tag: local, pullPolicy: Never }, so test_install_profile_local
  # needs langwatch/langwatch:local in the cluster. The workflow builds and
  # kind-loads only the real app image (langwatch/langwatch:3.17.0); nothing
  # produces :local. Under app.replicaCount=0 (values-e2e.yaml) the LWQL render
  # Job is the first workload to need the app image, and its ClickHouse mount is
  # now optional: false, so a missing :local blocks the whole install rather than
  # merely leaving the app scaled to zero.
  #
  # $APP_IMAGE is NOT trustworthy as the source: charts/langwatch/Makefile:10 sets
  # `APP_IMAGE := langwatch/langwatch:local`, and GNU make re-exports any variable
  # that came from the environment with the makefile's own value. So even though
  # the workflow exports APP_IMAGE=langwatch/langwatch:3.17.0, invoking this script
  # via `make` runs it with APP_IMAGE=langwatch/langwatch:local — a tag nobody
  # built. Resolve the source image without trusting APP_IMAGE alone.
  if docker image inspect langwatch/langwatch:local &>/dev/null 2>&1; then
    info "langwatch/langwatch:local already present; loading into Kind"
    kind load docker-image langwatch/langwatch:local --name "$CLUSTER_NAME"
  elif [[ -n "${APP_IMAGE:-}" && "$APP_IMAGE" != "langwatch/langwatch:local" ]] \
    && docker image inspect "$APP_IMAGE" &>/dev/null 2>&1; then
    info "Tagging $APP_IMAGE as langwatch/langwatch:local and loading into Kind"
    docker tag "$APP_IMAGE" langwatch/langwatch:local
    kind load docker-image langwatch/langwatch:local --name "$CLUSTER_NAME"
  else
    # Derive the chart default the same way the workflow's Resolve step does.
    # Read helm's (multi-KB) output ONCE into a variable, then extract with
    # here-strings: piping it straight into `awk '...exit'` makes awk close the
    # pipe on the first match while helm is still writing, and under `pipefail`
    # (set at the top) the SIGPIPE fails the $(...) and set -e aborts (exit 141).
    local repo tag default_image values
    values=$(helm show values "$CHART_DIR" 2>/dev/null) || values=""
    repo=$(awk '/^ *repository:/{print $2; exit}' <<<"$values")
    tag=$(awk '/^ *tag:/{print $2; exit}' <<<"$values")
    default_image="${repo}:${tag}"
    if [[ -n "$repo" && -n "$tag" ]] && docker image inspect "$default_image" &>/dev/null 2>&1; then
      info "Tagging chart default $default_image as langwatch/langwatch:local and loading into Kind"
      docker tag "$default_image" langwatch/langwatch:local
      kind load docker-image langwatch/langwatch:local --name "$CLUSTER_NAME"
    else
      fail "cannot produce langwatch/langwatch:local — the values-local.yaml profile pins images.app.tag=local (pullPolicy: Never) and the LWQL render Job needs it; tried: existing :local (absent), \$APP_IMAGE='${APP_IMAGE:-}' (absent or itself :local), chart default '${default_image}' (absent). Build/load the app image before running the install suites"
    fi
  fi

  pass "Images loaded"
}

# ─────────────────────────────────────────────────────────────────────────────
main() {
  # Start fresh locally; in CI (KEEP_CLUSTER=true) the cluster is pre-created
  if [[ "${KEEP_CLUSTER:-false}" != "true" ]]; then
    kind delete cluster --name "$CLUSTER_NAME" 2>/dev/null || true
  fi

  setup_kind
  wait_api

  # Update chart dependencies
  helm dependency update "$CHART_DIR" > /dev/null 2>&1

  # Phase 1: Template rendering (fast, no deploy)
  test_template_rendering
  test_profile_rendering
  test_access_nodeport
  test_access_ingress
  test_langwatch_endpoint
  test_auth_base_url
  test_backup_metrics_gate
  test_size_overlays
  test_component_toggles
  test_langy_disabled
  test_pod_security
  test_infra_overlays
  test_overlay_stacking
  test_workers_probes

  # Phase 2: Live installs (slower, needs Kind + images)
  load_images
  test_install_dev_nodeport
  test_install_minimal
  test_install_prod_ingress
  test_install_external_ch
  test_install_profile_local
  test_install_redis_valkey

  sep
  pass "All overlay E2E tests passed"
}

main "$@"

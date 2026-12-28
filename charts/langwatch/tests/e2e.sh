#!/usr/bin/env bash
# E2E tests for the langwatch Helm chart.
#
# Deploys the full stack (ClickHouse, PostgreSQL, Redis, app, workers) to a
# Kind cluster and verifies each component is reachable and functional.
#
# Requirements: kind, helm, kubectl, docker, jq
# Environment:
#   KEEP_CLUSTER=true  — skip Kind cluster deletion on exit (for debugging)
#   CLUSTER_NAME       — Kind cluster name (default: lw-test)
#   TIMEOUT            — helm --wait timeout in seconds (default: 480)
#   KEEP_CLUSTER and CLUSTER_NAME are passed through to test-helpers.sh

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-lw-test}"
RELEASE="lw"
NAMESPACE="lw-test"
CHART_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TIMEOUT="${TIMEOUT:-480}"

# Source shared helpers
# shellcheck source=../../lib/test-helpers.sh
source "$(cd "$(dirname "$0")/../../lib" && pwd)/test-helpers.sh"

trap cleanup_cluster EXIT

# ─── Pod selection helper ────────────────────────────────────────────────────
# Newest Ready, non-terminating pod matching a label selector. During a rolling
# update two pods share the label — the old ReplicaSet's pod Terminating, the new
# one Ready — and `jsonpath='{.items[0].metadata.name}'` sorts by name, so it can
# hand back the pod the kubelet is about to SIGKILL (a following `kc exec` then
# dies with exit 137). This returns the newest pod that is phase Running, carries
# no metadata.deletionTimestamp, and reports Ready=True, so `kc exec` always lands
# on the live replica. The deletionTimestamp exclusion matches wait_pod_ready.
ready_pod() {
  local selector="$1"
  kc get pod -l "$selector" -o json | jq -r '
    [ .items[]
      | select(.metadata.deletionTimestamp == null)
      | select(.status.phase == "Running")
      | select(any(.status.conditions[]?; .type == "Ready" and .status == "True")) ]
    | sort_by(.metadata.creationTimestamp)
    | last
    | .metadata.name // empty'
}

# ─── PostgreSQL helper ───────────────────────────────────────────────────────
# Argv-embedded query — only safe for simple queries with no double quotes or
# single-quoted literals (its only call site is `SELECT 1`). Suites needing
# real SQL (double-quoted Prisma identifiers, string literals) should use a
# local stdin-based `kc exec -i ... psql` variant instead.
pg_query() {
  local pod="$1" query="$2"
  kc exec "$pod" -- \
    sh -c "PGPASSWORD=e2etest psql -U postgres -d langwatch -t -c \"$query\"" \
    | tr -d ' \n'
}

# ─── in-cluster HTTP probe ───────────────────────────────────────────────────
# Asks a workload the same question a scraper (or the kubelet) would, from
# inside its own pod, and echoes "<status> <samples|no-samples>".
#
# Reporting the status AND whether the body actually carried metric samples in
# one value is deliberate: "can metrics be collected" is not answered by a 200
# alone. A gate that let the caller through but returned an empty body would
# pass a status-only assertion while collecting nothing.
#
# `node -e` rather than curl/wget — the app image is a Node image and is not
# guaranteed to ship either. `process_cpu_time_total` is the sentinel because
# the OpenTelemetry host-metrics collector every process starts in prometheus
# mode always records it, so its presence means real samples reached the caller.
#
#   http_probe <target> <port> <path> [bearer-token]
http_probe() {
  local target="$1" port="$2" path="$3" token="${4:-}"
  kc exec "$target" -- node -e '
const [port, path, token] = process.argv.slice(1);
const opts = { host: "127.0.0.1", port: Number(port), path, headers: {} };
if (token) opts.headers.authorization = "Bearer " + token;
require("http")
  .get(opts, (r) => {
    let body = "";
    r.setEncoding("utf8");
    r.on("data", (chunk) => { body += chunk; });
    r.on("end", () => {
      const hasSamples = /(^|\n)process_cpu_time_total/.test(body);
      console.log(r.statusCode + " " + (hasSamples ? "samples" : "no-samples"));
    });
  })
  .on("error", () => console.log("ERR ERR"));
' "$port" "$path" "$token" 2>/dev/null | tr -d '\r' | tail -1
}

# http_probe, retried for up to 60s while the port refuses the connection. A
# pod is Ready once /healthz answers, which can be before the metrics listener
# on 9464 binds. Any answer, including a refusal by the auth gate, returns at once.
http_probe_listening() {
  local result attempts=0
  result=$(http_probe "$@")
  while [[ "$result" == "ERR ERR" && $attempts -lt 30 ]]; do
    sleep 2; attempts=$((attempts + 1))
    result=$(http_probe "$@")
  done
  echo "$result"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: chart install
# ─────────────────────────────────────────────────────────────────────────────
test_install() {
  sep; info "Suite: chart install"

  # --wait-for-jobs so the install itself fails if the main-phase LWQL
  # render Job fails: `helm --wait` waits for workloads but NOT for Jobs, and
  # the LWQL access Secret is written by that Job, so without this an install
  # can "succeed" with ClickHouse serving no access model.
  helm_install --wait-for-jobs -f "$CHART_DIR/tests/values-e2e.yaml"
  pass "helm install"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: ClickHouse
# ─────────────────────────────────────────────────────────────────────────────
test_clickhouse() {
  sep; info "Suite: ClickHouse"

  local pod="${RELEASE}-clickhouse-0"
  wait_ch_ready "$pod"

  # HTTP ping directly inside the pod
  kc exec "$pod" -- \
    sh -c 'curl -sf http://localhost:8123/ping' | grep 'Ok\.' >/dev/null \
    && pass "ClickHouse HTTP /ping → Ok." \
    || fail "ClickHouse HTTP /ping failed"

  # Basic query
  assert_eq "SELECT 1" "$(ch_query "$pod" 'SELECT 1')" "1"

  # Create a table that mirrors the real langwatch schema pattern
  ch_query "$pod" "CREATE DATABASE IF NOT EXISTS langwatch"
  ch_query "$pod" "
    CREATE TABLE IF NOT EXISTS langwatch.spans (
      TraceId    String,
      SpanId     String,
      StartTime  DateTime64(3),
      TenantId   String
    ) ENGINE=MergeTree()
    ORDER BY (TenantId, TraceId, SpanId)"
  pass "Schema table created"

  # DML roundtrip
  ch_query "$pod" "TRUNCATE TABLE IF EXISTS langwatch.spans"
  ch_query "$pod" "
    INSERT INTO langwatch.spans VALUES
      ('t1', 's1', now64(), 'tenant-1'),
      ('t1', 's2', now64(), 'tenant-1')"
  local row_count
  row_count=$(ch_query "$pod" \
    "SELECT count() FROM langwatch.spans WHERE TenantId = 'tenant-1'")
  assert_eq "Tenant-scoped row count" "$row_count" "2"

  # Secret has expected name (the app deployment references ${RELEASE}-clickhouse)
  kc get secret "${RELEASE}-clickhouse" &>/dev/null \
    && pass "Secret ${RELEASE}-clickhouse exists" \
    || fail "Secret ${RELEASE}-clickhouse missing"

  # Headless service exists (required by StatefulSet)
  kc get svc "${RELEASE}-clickhouse-headless" &>/dev/null \
    && pass "Headless service ${RELEASE}-clickhouse-headless exists" \
    || fail "Headless service ${RELEASE}-clickhouse-headless missing"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: PostgreSQL
# ─────────────────────────────────────────────────────────────────────────────
test_postgresql() {
  sep; info "Suite: PostgreSQL"

  wait_pod_ready "app.kubernetes.io/component=postgresql"
  pass "PostgreSQL pod ready"

  local pod
  pod=$(ready_pod "app.kubernetes.io/component=postgresql")

  local result
  result=$(pg_query "$pod" "SELECT 1")
  assert_eq "PostgreSQL SELECT 1" "$result" "1"

  kc get secret "${RELEASE}-postgresql" &>/dev/null \
    && pass "Secret ${RELEASE}-postgresql exists" \
    || fail "Secret ${RELEASE}-postgresql missing"

  kc get svc "${RELEASE}-postgresql" &>/dev/null \
    && pass "Service ${RELEASE}-postgresql exists" \
    || fail "Service ${RELEASE}-postgresql missing"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Redis
# ─────────────────────────────────────────────────────────────────────────────
test_redis() {
  sep; info "Suite: Redis"

  wait_pod_ready "app.kubernetes.io/component=redis"
  pass "Redis pod ready"

  local pod
  pod=$(ready_pod "app.kubernetes.io/component=redis")

  local pong
  pong=$(kc exec "$pod" -- redis-cli ping)
  assert_eq "Redis PING → PONG" "$pong" "PONG"

  kc exec "$pod" -- redis-cli SET e2e:key "hello" > /dev/null
  local val
  val=$(kc exec "$pod" -- redis-cli GET e2e:key)
  assert_eq "Redis SET/GET roundtrip" "$val" "hello"

  kc get svc "${RELEASE}-redis-master" &>/dev/null \
    && pass "Service ${RELEASE}-redis-master exists" \
    || fail "Service ${RELEASE}-redis-master missing"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Kubernetes resources
# Verify services, deployments, and secrets have the names the app expects.
# ─────────────────────────────────────────────────────────────────────────────
test_resources() {
  sep; info "Suite: Kubernetes resources"

  for svc in \
    "${RELEASE}-clickhouse" \
    "${RELEASE}-clickhouse-headless" \
    "${RELEASE}-postgresql" \
    "${RELEASE}-redis-master"; do
    if kc get svc "$svc" &>/dev/null; then
      pass "Service $svc"
    else
      fail "Service $svc missing"
    fi
  done

  # App Deployment is created even with replicaCount=0
  if kc get deployment "${RELEASE}-app" &>/dev/null; then
    pass "Deployment ${RELEASE}-app"
  else
    fail "Deployment ${RELEASE}-app missing"
  fi

  # workers.enabled=false: the worker is a sidecar in the app pod, no Deployment
  if kc get deployment "${RELEASE}-workers" &>/dev/null; then
    fail "Deployment ${RELEASE}-workers present (worker should be a sidecar)"
  else
    pass "No workers Deployment (worker runs as an app sidecar)"
  fi
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: ClickHouse URL secret — langwatch chart owns the secret
# ─────────────────────────────────────────────────────────────────────────────
test_clickhouse_url_secret() {
  sep; info "Suite: ClickHouse URL secret"

  local secret_name="${RELEASE}-clickhouse"

  # Secret must exist with all three keys
  kc get secret "$secret_name" &>/dev/null \
    && pass "Secret $secret_name exists" \
    || fail "Secret $secret_name missing"

  # Verify all required keys are present
  for key in password clusterSecret url; do
    local val
    val=$(kc get secret "$secret_name" -o jsonpath="{.data.${key}}" 2>/dev/null)
    if [[ -n "$val" ]]; then
      pass "Secret key '$key' present"
    else
      fail "Secret key '$key' missing from $secret_name"
    fi
  done

  # URL must contain the password
  local pw url
  pw=$(kc get secret "$secret_name" -o jsonpath='{.data.password}' | base64 -d)
  url=$(kc get secret "$secret_name" -o jsonpath='{.data.url}' | base64 -d)

  if grep -qF "$pw" <<<"$url"; then
    pass "URL contains the password"
  else
    fail "URL does not contain the password: url=$url"
  fi

  # URL must point at the chart-managed ClickHouse service
  local expected_host="${RELEASE}-clickhouse:8123"
  if grep -qF "$expected_host" <<<"$url"; then
    pass "URL points at $expected_host"
  else
    fail "URL does not contain $expected_host: url=$url"
  fi

  # App deployment must reference the secret via secretKeyRef (not inline value)
  local ref_name
  ref_name=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].valueFrom.secretKeyRef.name}' 2>/dev/null)
  assert_eq "App CLICKHOUSE_URL via secretKeyRef" "$ref_name" "$secret_name"

  local ref_key
  ref_key=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].valueFrom.secretKeyRef.key}' 2>/dev/null)
  assert_eq "App CLICKHOUSE_URL key = url" "$ref_key" "url"

  # No CLICKHOUSE_PASSWORD env var should be present (URL is self-contained)
  local ch_pw_env
  ch_pw_env=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_PASSWORD")].name}' 2>/dev/null)
  if [[ -z "$ch_pw_env" ]]; then
    pass "No CLICKHOUSE_PASSWORD env var (URL is self-contained)"
  else
    fail "CLICKHOUSE_PASSWORD env var should not exist in default mode"
  fi

  # Subchart must NOT have created its own secret (langwatch chart owns it)
  # Verify by checking the secret's labels — should have langwatch labels, not subchart labels
  local managed_by
  managed_by=$(kc get secret "$secret_name" -o jsonpath='{.metadata.labels.app\.kubernetes\.io/component}')
  assert_eq "Secret owned by langwatch chart (component=clickhouse)" "$managed_by" "clickhouse"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: helm upgrade — ClickHouse password and URL preserved
# Recorded after install, compared after the main release's three upgrades.
# ─────────────────────────────────────────────────────────────────────────────
CH_PW_BEFORE=""
CH_URL_BEFORE=""

record_clickhouse_credentials() {
  CH_PW_BEFORE=$(kc get secret "${RELEASE}-clickhouse" \
    -o jsonpath='{.data.password}' | base64 -d)
  CH_URL_BEFORE=$(kc get secret "${RELEASE}-clickhouse" \
    -o jsonpath='{.data.url}' | base64 -d)
  [[ -n "$CH_PW_BEFORE" && -n "$CH_URL_BEFORE" ]] \
    || fail "ClickHouse credentials could not be recorded before the upgrades"
}

test_upgrade() {
  sep; info "Suite: helm upgrade — ClickHouse credentials preserved"

  local pw_before="$CH_PW_BEFORE" url_before="$CH_URL_BEFORE"
  [[ -n "$pw_before" ]] || fail "record_clickhouse_credentials did not run before the upgrades"

  local pw_after url_after
  pw_after=$(kc get secret "${RELEASE}-clickhouse" \
    -o jsonpath='{.data.password}' | base64 -d)
  url_after=$(kc get secret "${RELEASE}-clickhouse" \
    -o jsonpath='{.data.url}' | base64 -d)

  assert_eq "ClickHouse password unchanged after upgrade" "$pw_after" "$pw_before"
  assert_eq "ClickHouse URL unchanged after upgrade" "$url_after" "$url_before"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: external ClickHouse — no ClickHouse resources created
# ─────────────────────────────────────────────────────────────────────────────
test_external_clickhouse() {
  sep; info "Suite: external ClickHouse (chartManaged=false)"

  # Clean up the main release first
  helm_uninstall "$RELEASE"

  local ext_release="${RELEASE}-ext"

  # Install with a different release name directly (can't use helm_install which hardcodes RELEASE)
  wait_api
  hc upgrade "$ext_release" "$CHART_DIR" --install \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set clickhouse.chartManaged=false \
    --set clickhouse.external.url.value="http://fake-ch:8123/default" \
    --set gateway.chartManaged=false \
    --create-namespace --wait --atomic --timeout "${TIMEOUT}s"
  pass "helm install with external ClickHouse"

  # No ClickHouse StatefulSet or Secrets created
  kc get statefulset "${ext_release}-clickhouse" &>/dev/null \
    && fail "ClickHouse StatefulSet should not exist for external mode" \
    || pass "No ClickHouse StatefulSet (external mode)"

  kc get secret "${ext_release}-clickhouse" &>/dev/null \
    && fail "ClickHouse Secret should not exist for external mode" \
    || pass "No ClickHouse Secret (external mode)"

  # App Deployment should have CLICKHOUSE_URL env set to the external value (plain, not secretKeyRef)
  local ch_url
  ch_url=$(kc get deployment "${ext_release}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].value}')
  assert_eq "CLICKHOUSE_URL = external value" "$ch_url" "http://fake-ch:8123/default"

  # No secretKeyRef for CLICKHOUSE_URL in external mode
  local ch_url_ref
  ch_url_ref=$(kc get deployment "${ext_release}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].valueFrom.secretKeyRef.name}' 2>/dev/null)
  if [[ -z "$ch_url_ref" ]]; then
    pass "No secretKeyRef for CLICKHOUSE_URL (external mode uses plain value)"
  else
    fail "CLICKHOUSE_URL should not use secretKeyRef in external mode"
  fi

  helm_uninstall "$ext_release"
}

# ─────────────────────────────────────────────────────────────────────────────
# Upgrades of the main release. Each one is a full pod roll, so suites whose
# values do not conflict share one and assert back to back afterwards. Values
# are cumulative: every upgrade keeps the app and the workers Deployment on.
# ─────────────────────────────────────────────────────────────────────────────
METRICS_KEY="e2e-metrics-key"
METRICS_SECRET="lw-metrics-key"

# Upgrade 1 of 3: app (1 replica) and the workers Deployment.
# Asserted by test_app, test_workers and test_lwql.
deploy_app_and_workers() {
  sep; info "Deploy: app and workers enabled"
  hc upgrade "$RELEASE" "$CHART_DIR" \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set app.replicaCount=1 \
    --set workers.enabled=true \
    --set workers.replicaCount=1 \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade (app enabled, workers deployed)"
}

# Upgrade 2 of 3: LWQL sql mode plus a metrics key as a plain chart value.
# The two are independent, so test_lwql_sql_mode_single_node and
# test_metrics_plain_key both assert on this one roll. The raised app memory
# gives the sql-mode suite's second Node process headroom.
deploy_sql_mode_and_metrics_key() {
  sep; info "Deploy: LWQL_ACCESS_MODEL_MODE=sql and a plain metrics key"
  hc upgrade "$RELEASE" "$CHART_DIR" \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set app.replicaCount=1 \
    --set workers.enabled=true \
    --set workers.replicaCount=1 \
    --set app.extraEnvs[0].name=LWQL_ACCESS_MODEL_MODE \
    --set app.extraEnvs[0].value=sql \
    --set-string clickhouse.env.DEFAULT_USER_ACCESS_MANAGEMENT=true \
    --set app.resources.requests.memory=512Mi \
    --set app.resources.limits.memory=2Gi \
    --set app.telemetry.metrics.enabled=true \
    --set-string "app.telemetry.metrics.apiKey.value=${METRICS_KEY}" \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade (app LWQL_ACCESS_MODEL_MODE=sql, metrics key as plain value)"
}

# Upgrade 3 of 3: metrics key from a Secret, and the local-FS stored-objects
# backend switched on for the first time (the Deployment-strategy boundary).
# sql mode is dropped here. Asserted by test_metrics_secret_key and
# test_upgrade_strategy_boundary.
deploy_metrics_secret_and_local_fs() {
  sep; info "Deploy: metrics key from a Secret, local-FS stored objects"
  kc delete secret "$METRICS_SECRET" 2>/dev/null || true
  kc create secret generic "$METRICS_SECRET" \
    --from-literal="apiKey=${METRICS_KEY}"
  pass "Metrics key Secret created"

  hc upgrade "$RELEASE" "$CHART_DIR" \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set app.replicaCount=1 \
    --set workers.enabled=true \
    --set workers.replicaCount=1 \
    --set app.telemetry.metrics.enabled=true \
    --set "app.telemetry.metrics.apiKey.secretKeyRef.name=${METRICS_SECRET}" \
    --set app.telemetry.metrics.apiKey.secretKeyRef.key=apiKey \
    --set app.storedObjects.localFilesystem.enabled=true \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade (metrics key from secretKeyRef, local-FS stored objects)"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: App health check
# Runs after deploy_app_and_workers and verifies /api/health.
# ─────────────────────────────────────────────────────────────────────────────
test_app() {
  sep; info "Suite: app health check"

  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  pass "App pod ready"

  local pod
  pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")

  # The /api/health endpoint returns 204
  local http_code
  http_code=$(kc exec "$pod" -- \
    curl -sf -o /dev/null -w '%{http_code}' http://localhost:5560/api/health)
  assert_eq "App /api/health returns 204" "$http_code" "204"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: LangWatchQL access model — rendered delivery (issue #8258, epic tasks#889)
# Runs after test_app. The app owns the access model in code; on chart-managed
# ClickHouse it is DELIVERED as rendered users.d/config.d files carried in the
# <release>-lwql-clickhouse-access Secret and mounted on EVERY replica — not
# provisioned by SQL DDL against the one pod behind the Service. So the
# restricted user, its settings profile and its row policies live in the
# users_xml store (AC3), and the PostgreSQL named collection comes from a
# config.d file. This single-replica suite asserts the whole set on every
# ClickHouse pod (one here), the restricted identity is genuinely restricted,
# a tenant-filtered query succeeds through the ClusterIP Service, the endpoint
# refuses while the backend objects stand (flag-off AC), and the app's
# view/backfill provisioning is idempotent. test_lwql_replicas covers the
# multi-replica and scale-up cases.
# ─────────────────────────────────────────────────────────────────────────────
# The LWQL access model is DELIVERED by the <release>-lwql-access-render Job
# (named by a hash of its spec; main-phase on install, pre-upgrade hook on upgrade so
# the new Secret lands before the pod roll). `helm --wait` does not wait for Jobs, and the
# ClickHouse mount is required, so a failed render leaves ClickHouse stuck rather
# than silently accessless — but assert Complete explicitly anyway, and dump the
# Job/pod events on failure so a broken render is diagnosable without a re-run.
assert_render_job_complete() {
  local job
  job=$(kc get jobs --sort-by=.metadata.creationTimestamp -o name 2>/dev/null | sed 's|.*/||' \
    | grep -E "^${RELEASE}-lwql-access-render-[0-9a-f]{10}$" | tail -1)
  if [ -z "$job" ]; then
    fail "LWQL render Job not found (expected ${RELEASE}-lwql-access-render-<spec hash>)"
    return
  fi
  if kc wait --for=condition=complete "job/${job}" --timeout="${TIMEOUT}s" 2>/dev/null; then
    pass "LWQL render Job ${job} reached Complete"
  else
    fail "LWQL render Job ${job} did not complete"
    info "--- render Job events ---"
    kc describe "job/${job}" 2>&1 | sed -n '/Events:/,$p' | head -30 || true
    local jpod
    jpod=$(kc get pods -l "job-name=${job}" -o name 2>/dev/null | head -1)
    if [ -n "$jpod" ]; then
      info "--- render Job pod events ---"
      kc describe "$jpod" 2>&1 | sed -n '/Events:/,$p' | head -40 || true
    fi
  fi
}

# @scenario "A single-replica deployment provisions LangWatchQL unchanged"
test_lwql() {
  sep; info "Suite: LangWatchQL access model (app self-provisioned)"

  # The access model only exists because the render Job wrote its Secret.
  assert_render_job_complete

  local app_pod
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")

  # Discover ClickHouse pods (may be multiple in clustered mode)
  local pods
  pods=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||')
  # Use the first pod for queries (same data visible on all replicas)
  local pod
  pod=$(head -1 <<<"$pods")

  # ClickHouse access model — DELIVERED as rendered users.d/config.d files in the
  # <release>-lwql-clickhouse-access Secret, mounted on every replica (issue
  # #8258). The restricted identity, its profile and its row policies therefore
  # live in the users_xml store (not the SQL/local_directory store the old DDL
  # path used), and the PostgreSQL named collection comes from a config.d file.
  # AC3: assert the whole set on every ClickHouse pod, not just the one behind
  # the Service.
  #
  # langwatch_lwql authenticates with LWQL_CLICKHOUSE_PASSWORD, which the render
  # Job read from the chart-owned LWQL password Secret and wrote into the mounted
  # user file as its password_sha256_hex.
  local lwql_pw
  lwql_pw=$(kc get secret "${RELEASE}-lwql-passwords" \
    -o jsonpath='{.data.LWQL_CLICKHOUSE_PASSWORD}' | base64 -d)

  local p
  for p in $pods; do
    assert_eq "[$p] restricted user langwatch_lwql exists" \
      "$(ch_query "$p" "SELECT count() FROM system.users WHERE name='langwatch_lwql'")" "1"
    assert_eq "[$p] langwatch_lwql delivered as a rendered users_xml user" \
      "$(ch_query "$p" "SELECT storage FROM system.users WHERE name='langwatch_lwql'")" "users_xml"
    # The app names the profile `<database>_profile` — "langwatch_profile" for
    # the e2e ClickHouse database "langwatch".
    assert_eq "[$p] settings profile langwatch_profile exists" \
      "$(ch_query "$p" "SELECT count() FROM system.settings_profiles WHERE name='langwatch_profile'")" "1"
    assert_eq "[$p] langwatch_profile delivered as a rendered users_xml profile" \
      "$(ch_query "$p" "SELECT storage FROM system.settings_profiles WHERE name='langwatch_profile'")" "users_xml"
    local pol
    pol=$(ch_query "$p" "SELECT count() FROM system.row_policies WHERE database='langwatch'")
    if [ "${pol:-0}" -ge 2 ]; then
      pass "[$p] both row policies delivered on langwatch ($pol)"
    else
      fail "[$p] expected the two LangWatchQL row policies on langwatch, found ${pol:-0}"
    fi
    # PostgreSQL bridge, ClickHouse side: the lwql_postgres named collection,
    # delivered in the config.d file. The engine tables that consume it, the
    # lwql_ro reader role and the approved views are exercised on the first pod
    # below and by the app's own suites.
    assert_eq "[$p] named collection lwql_postgres exists" \
      "$(ch_query "$p" "SELECT count() FROM system.named_collections WHERE name='lwql_postgres'")" "1"
    assert_eq "[$p] per-database alias lwql_postgres_langwatch exists" \
      "$(ch_query "$p" "SELECT count() FROM system.named_collections WHERE name='lwql_postgres_langwatch'")" "1"
    # The restricted identity, on this pod: authenticates, reads zero key-map
    # rows without a tenant capability (row policy default-deny), no admin surface.
    assert_eq "[$p] restricted identity authenticates" \
      "$(kc exec "$p" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" -q 'SELECT 1')" "1"
    assert_eq "[$p] key map reads empty without a tenant capability" \
      "$(kc exec "$p" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" -q 'SELECT count() FROM langwatch.lwql_api_key_tenant_map')" "0"
    if kc exec "$p" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" \
      -q 'SELECT count() FROM system.users' &>/dev/null; then
      fail "[$p] restricted identity can read system.users"
    else
      pass "[$p] restricted identity denied system.users"
    fi
  done

  # AC3: a tenant-filtered query succeeds through the ClusterIP Service no matter
  # which pod answers. Send it several times so a multi-replica deployment lands
  # on more than one backend; the row policy default-denies (0 rows) without a
  # capability, which is the tenant filter doing its job. The app pod is the
  # client, dialing the Service by name over HTTP as the restricted identity
  # (headers, not URL params, so the base64 password needs no escaping).
  local svc_ok=0 svc_try svc_out
  for svc_try in 1 2 3 4 5 6; do
    svc_out=$(kc exec "$app_pod" -- curl -s -m 10 \
      -H "X-ClickHouse-User: langwatch_lwql" \
      -H "X-ClickHouse-Key: $lwql_pw" \
      "http://${RELEASE}-clickhouse:8123/" \
      --data-binary "SELECT count() FROM langwatch.lwql_api_key_tenant_map" 2>/dev/null | tr -d ' \r\n')
    if [ "$svc_out" = "0" ]; then svc_ok=$((svc_ok + 1)); fi
  done
  assert_eq "tenant-filtered query through the ClusterIP Service succeeds on every hit" "$svc_ok" "6"

  # The endpoint stays shut while the backend objects above all stand
  # provisioned. Asserted unauthenticated, so this pins the auth gate, not the
  # `release_lwql_workbench` flag — minting a project API key inside the
  # cluster to reach the flag branch belongs with the endpoint's own tests,
  # which cover it. What it does prove here is that provisioning the access
  # model does not, by itself, open the route.
  local http_code
  http_code=$(kc exec "$app_pod" -- curl -s -o /dev/null -w '%{http_code}' \
    -X POST -H 'Content-Type: application/json' -d '{"sql":"SELECT 1"}' \
    http://localhost:5560/api/v1/query)
  assert_eq "query endpoint refuses unauthenticated" "$http_code" "401"

  # The app owns the whole access model AND the LangWatchQL VIEWS: the
  # restricted identity, profile, row policies, lwql_postgres, the ClickHouse
  # views over its own tables, the PostgreSQL approved views, and the
  # api-key -> tenant backfill. Re-invoking the app's provision task must be
  # IDEMPOTENT: exit 0, actually provision, and disturb neither the key-map
  # rows nor the identity it already created.
  local rows_before rows_after provision_out
  rows_before=$(ch_query "$pod" "SELECT count() FROM langwatch.lwql_api_key_tenant_map")
  if provision_out=$(kc exec "$app_pod" -- sh -c 'cd /app/apps/tasks && pnpm run task lwql-provision' 2>&1); then
    pass "re-running lwql:provision succeeds"
  else
    fail "re-running lwql:provision failed:
$provision_out"
  fi
  # Non-vacuity guard (review 5115397477): before the LWQL_* connection was wired
  # to the app pod, lwqlConnectionFromEnv returned null and this task logged
  # "LWQL not configured, skipping" and did nothing — every assertion here passed
  # against a feature that never ran. If that line reappears, the connection env
  # regressed and this whole suite is meaningless, so fail on it explicitly.
  if grep -qiE 'LWQL not configured, skipping|skipping provisioning this boot' <<<"$provision_out"; then
    fail "lwql:provision skipped as unconfigured — the full LWQL_* connection is not wired to the app pod (regression of the P1 fix)"
  else
    pass "lwql:provision ran (did not skip as unconfigured)"
  fi
  # Proof the provisioning path EXECUTED, not merely that it exited 0: the app
  # creates its catalog views in the LWQL database. `traces` is the canonical
  # entry (modules/analytics/process/src/rules/lwql-view-catalog.rules.ts).
  assert_eq "app-owned LWQL view langwatch.traces provisioned" \
    "$(ch_query "$pod" "SELECT count() FROM system.tables WHERE database='langwatch' AND name='traces' AND engine='View'")" "1"
  rows_after=$(ch_query "$pod" "SELECT count() FROM langwatch.lwql_api_key_tenant_map")
  assert_eq "key-map rows unchanged after re-provisioning" "$rows_after" "$rows_before"
  assert_eq "still exactly one restricted user" \
    "$(ch_query "$pod" "SELECT count() FROM system.users WHERE name='langwatch_lwql'")" "1"

  # End-to-end bridge proof (issue #6635 / langwatch-saas#1168). The lwql_postgres
  # named collection dials PostgreSQL as the dedicated reader lwql_ro, which
  # lwql:provision above just converged from LWQL_POSTGRES_READER_PASSWORD (the
  # same key the ClickHouse pod mounts for the collection). Existence of the
  # collection (asserted above) is only config; this READS an approved view
  # THROUGH it, forcing ClickHouse to actually authenticate to PostgreSQL as
  # lwql_ro. The old default dialed as the superuser `postgres` with the reader
  # key as its password — a credential that does not exist — so this query errored
  # while the config still rendered. A wrong bridge password fails here; a correct
  # one returns a count. `lwql_annotations` is the approved view lwql:provision
  # created and granted lwql_ro SELECT on (postgres-resident dataset "annotations"
  # in the app catalog, modules/analytics/process/src/rules). The default ClickHouse user issues the query — the
  # collection fixes the PostgreSQL identity regardless of the ClickHouse caller,
  # so this probes the bridge, not langwatch_lwql's own grants. (The
  # postgres-resident ClickHouse views themselves are the full-model scenario
  # deferred to #7387; the collection is dialable without them.)
  local bridge_out
  if bridge_out=$(ch_query "$pod" \
      "SELECT count() FROM postgresql(lwql_postgres, table='lwql_annotations')" 2>&1); then
    pass "lwql_postgres bridge reads PostgreSQL as lwql_ro (count=$bridge_out)"
  else
    fail "lwql_postgres bridge failed to read through the named collection — lwql_ro is likely absent or its password diverged from the collection's reader key:
$bridge_out"
  fi
}

# ── AC9: `sql` mode is PERMITTED on a single node (issue #8258) ──────────────
# DoD (tasks#889): prove sql mode provisions on one node — the counterpart to
# test_lwql_replicas_sql_refused proving it is refused on a multi-host cluster.
# The chart default is rendered mode; deploy_sql_mode_and_metrics_key flips
# THIS single-replica release to sql mode via app env, and this proves the AC9
# cluster guard permits it (system.clusters shows no multi-host own-cluster
# here, so the guard returns rather than fail-closing).
#
# The rendered users_xml access model stays mounted, so sql-mode DDL for the
# user/profile/policies cannot create a second, SQL-store copy of a
# users_xml-owned entity: it yields to the read-only config store (tolerated
# 495 ACCESS_STORAGE_READONLY). That yield is exactly the non-vacuity signal
# that the sql-mode DDL path really ran, on a node the guard did NOT refuse —
# so this asserts the yield, not a "storage != users_xml" row, which is
# unreachable while rendered delivery owns the name.
# @scenario "On a single node, sql mode is permitted and provisions the access model"
test_lwql_sql_mode_single_node() {
  sep; info "Suite: LangWatchQL sql mode on a single node (AC9)"

  local app_pod lwql_pw svc_out
  lwql_pw=$(kc get secret "${RELEASE}-lwql-passwords" \
    -o jsonpath='{.data.LWQL_CLICKHOUSE_PASSWORD}' | base64 -d)

  # The env really applied, and the app booted Ready in sql mode — the guard
  # permitted it rather than fail-closing the boot.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  assert_eq "app deployment carries LWQL_ACCESS_MODEL_MODE=sql" \
    "$(kc get deploy "${RELEASE}-app" -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="LWQL_ACCESS_MODEL_MODE")].value}')" \
    "sql"
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")

  # Run the converge in the app pod and capture its output, so the assertions
  # read this run's log rather than whatever the workers pod logged at boot
  # (hence the raised app memory limit: a second Node process beside the live
  # server). On a single node the guard returns (own-cluster host count <= 1),
  # so the run must NOT log the refusal, and it must show the config-store
  # yield — proof the sql-mode DDL path executed against a permitted node.
  local sql_provision_out
  if sql_provision_out=$(kc exec "$app_pod" -- sh -c 'cd /app/apps/tasks && pnpm run task lwql-provision' 2>&1); then
    pass "sql-mode lwql:provision succeeds on a single node"
  else
    fail "sql-mode lwql:provision failed on a single node:
$sql_provision_out"
  fi
  if grep -qiE 'sql mode refused|LwqlSqlModeUnsafeOnClusterError' <<<"$sql_provision_out"; then
    fail "AC9 guard refused sql mode on a SINGLE node — it must only refuse on a multi-host cluster:
$sql_provision_out"
  else
    pass "AC9 guard permits sql mode on a single node (no refusal)"
  fi
  if grep -qiE 'defined in the ClickHouse config store|read-only' <<<"$sql_provision_out"; then
    pass "sql-mode DDL ran and yielded to the mounted users_xml access model (non-vacuous)"
  else
    fail "sql-mode converge showed no config-store yield — the sql DDL path may not have run:
$sql_provision_out"
  fi

  # The access model still stands under sql mode: the tenant-filtered query
  # through the Service still succeeds (the mounted model is untouched).
  svc_out=$(kc exec "$app_pod" -- curl -s -m 10 \
    -H "X-ClickHouse-User: langwatch_lwql" \
    -H "X-ClickHouse-Key: $lwql_pw" \
    "http://${RELEASE}-clickhouse:8123/" \
    --data-binary "SELECT count() FROM langwatch.lwql_api_key_tenant_map" 2>/dev/null | tr -d ' \r\n')
  assert_eq "tenant-filtered query still succeeds under sql mode" "$svc_out" "0"
  # Left in sql mode on purpose: deploy_metrics_secret_and_local_fs drops the
  # env, and sql mode only yielded here (ClickHouse state is identical to
  # rendered mode), so nothing downstream depends on reverting it.
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: LangWatchQL access model on THREE replicas, then scaled to FOUR (AC3)
# The single-replica suite proves the delivery mechanism; this proves the whole
# point of the epic — that every pod of a multi-replica deployment carries the
# access set, and a pod added by scaling up gets it with no application action.
#
# Does its own clean install at replicas=3 (a StatefulSet cannot transition
# MergeTree->ReplicatedMergeTree in place). test_lwql_upgrade_from_main and
# test_lwql_replicas_sql_refused then run on this same release, in that order.
# ─────────────────────────────────────────────────────────────────────────────
# @scenario "Every replica of a three-replica deployment carries the whole access set"
# @scenario "A pod added by scaling up carries the access set with no application action"
test_lwql_replicas() {
  sep; info "Suite: LangWatchQL access model across replicas (3, then scaled to 4)"

  # Clean slate so ClickHouse comes up as a 3-node ReplicatedMergeTree cluster.
  helm_uninstall
  helm_install \
    --wait-for-jobs \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    -f "$CHART_DIR/tests/values-e2e-replicas.yaml" \
    --set app.replicaCount=1
  pass "helm install (chart-managed ClickHouse, replicas=3)"

  # The render Job (main-phase) must have delivered the access Secret before the
  # ClickHouse pods can mount it; --wait-for-jobs above already fails the install
  # if it did not, but assert it explicitly for a clear signal + events.
  assert_render_job_complete

  # Every one of the three pods must carry the whole access set, delivered by the
  # mounted Secret the main-phase render Job wrote before the pods came up.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 600

  local app_pod pods p lwql_pw
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")
  pods=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||')
  lwql_pw=$(kc get secret "${RELEASE}-lwql-passwords" \
    -o jsonpath='{.data.LWQL_CLICKHOUSE_PASSWORD}' | base64 -d)

  local pod_count
  pod_count=$(printf '%s\n' "$pods" | grep -c . || true)
  assert_eq "three ClickHouse replicas are up" "$pod_count" "3"

  for p in $pods; do
    assert_eq "[$p] langwatch_lwql delivered as a rendered users_xml user" \
      "$(ch_query "$p" "SELECT storage FROM system.users WHERE name='langwatch_lwql'")" "users_xml"
    assert_eq "[$p] settings profile langwatch_profile present" \
      "$(ch_query "$p" "SELECT count() FROM system.settings_profiles WHERE name='langwatch_profile'")" "1"
    local pol
    pol=$(ch_query "$p" "SELECT count() FROM system.row_policies WHERE database='langwatch'")
    if [ "${pol:-0}" -ge 2 ]; then
      pass "[$p] both row policies present ($pol)"
    else
      fail "[$p] expected the two LangWatchQL row policies, found ${pol:-0}"
    fi
    assert_eq "[$p] named collection lwql_postgres present" \
      "$(ch_query "$p" "SELECT count() FROM system.named_collections WHERE name='lwql_postgres'")" "1"
    assert_eq "[$p] restricted identity authenticates" \
      "$(kc exec "$p" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" -q 'SELECT 1')" "1"
  done

  # AC3: the tenant-filtered query succeeds through the ClusterIP Service across
  # many hits, so it holds no matter which of the three pods answers.
  local svc_ok=0 svc_try svc_out
  for svc_try in $(seq 1 12); do
    svc_out=$(kc exec "$app_pod" -- curl -s -m 10 \
      -H "X-ClickHouse-User: langwatch_lwql" \
      -H "X-ClickHouse-Key: $lwql_pw" \
      "http://${RELEASE}-clickhouse:8123/" \
      --data-binary "SELECT count() FROM langwatch.lwql_api_key_tenant_map" 2>/dev/null | tr -d ' \r\n')
    if [ "$svc_out" = "0" ]; then svc_ok=$((svc_ok + 1)); fi
  done
  assert_eq "tenant-filtered query through the Service succeeds on every hit across three pods" "$svc_ok" "12"

  # AC3: scale the StatefulSet to a fourth pod and assert it carries the access
  # set with NO application action — the pod mounts the same Secret at boot.
  # Scaled with kubectl (not helm) on purpose: the chart requires odd replicas
  # for Keeper quorum, and this exercises the raw "a new pod appears" case a
  # rebuild or autoscale would produce. Keeper stays at three.
  info "Scaling ClickHouse StatefulSet to 4 replicas (kubectl, bypassing the odd-replicas chart guard)"
  kc scale statefulset "${RELEASE}-clickhouse" --replicas=4
  local new_pod="${RELEASE}-clickhouse-3"
  # Wait until the new pod can answer at all, then assert the mounted access set.
  # Probe with the credentialed helper (default-password.yaml sets a password on
  # the default user, so a bare clickhouse-client is rejected 516 and the pod
  # looks unqueryable even once it is Ready).
  local attempts=0
  until ch_query "$new_pod" 'SELECT 1' &>/dev/null; do
    sleep 5; attempts=$((attempts + 1))
    if [[ $attempts -ge 60 ]]; then
      fail "scaled-up pod $new_pod never became queryable after 300s"
      return
    fi
  done
  assert_eq "scaled-up pod $new_pod carries langwatch_lwql in the users_xml store, no app action" \
    "$(ch_query "$new_pod" "SELECT storage FROM system.users WHERE name='langwatch_lwql'")" "users_xml"
  assert_eq "scaled-up pod $new_pod carries the lwql_postgres named collection" \
    "$(ch_query "$new_pod" "SELECT count() FROM system.named_collections WHERE name='lwql_postgres'")" "1"
  assert_eq "scaled-up pod $new_pod authenticates the restricted identity" \
    "$(kc exec "$new_pod" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" -q 'SELECT 1')" "1"

  # Back to three before the next upgrade. Its pre-upgrade migrate hook dials the
  # ClickHouse Service, and the fourth pod is outside the rendered cluster, so it
  # never received the Replicated database: a statement routed there fails with
  # "Database langwatch does not exist".
  kc scale statefulset "${RELEASE}-clickhouse" --replicas=3
  if ! kc wait --for=delete "pod/$new_pod" --timeout=180s; then
    fail "scaled-up pod $new_pod did not go away after scaling back to 3"
    return
  fi
}

# ── AC9: `sql` mode is REFUSED on a multi-host cluster (issue #8258) ─────────
# The counterpart to test_lwql_sql_mode_single_node. This release is a
# 3-host ReplicatedMergeTree cluster: system.clusters carries an is_local=1
# cluster with three distinct hosts, and the chart-managed server writes no
# `replicated` user directory (its access store stays local). So sql mode must
# fail-closed — DDL would reach only the one host behind the Service. The
# refusal is inside the non-fatal boot boundary: the app stays Ready and logs
# the refusal (host count + replicated-directory count, never statement text),
# and NO SQL-store copy of the restricted user appears on any replica.
#
# Runs on the release test_lwql_upgrade_from_main left behind; it keeps that
# suite's catalog annotation so only the app rolls, as it did on a fresh one.
# @scenario "On a multi-host cluster, sql mode is refused and provisions nothing"
test_lwql_replicas_sql_refused() {
  sep; info "Suite: LangWatchQL sql mode refused on a multi-host cluster (AC9)"

  local app_pod pods p
  info "AC9: enabling sql mode on the 3-host cluster"
  hc upgrade "$RELEASE" "$CHART_DIR" \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    -f "$CHART_DIR/tests/values-e2e-replicas.yaml" \
    --set app.replicaCount=1 \
    --set-string 'clickhouse.podAnnotations.langwatch\.com/lwql-access-catalog=e2e-upgrade' \
    --set app.extraEnvs[0].name=LWQL_ACCESS_MODEL_MODE \
    --set app.extraEnvs[0].value=sql \
    --set-string clickhouse.env.DEFAULT_USER_ACCESS_MANAGEMENT=true \
    --set app.resources.requests.memory=512Mi \
    --set app.resources.limits.memory=2Gi \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade (app LWQL_ACCESS_MODEL_MODE=sql, 3-host cluster)"

  # (a) The app boots Ready despite the refusal — a fail-closed access model, not
  # a crashlooping deployment.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")
  pass "app pod Ready under sql mode on a multi-host cluster (refusal is non-fatal)"

  # (b) The refusal is logged, by name and/or its stable message, with its two
  # counts. The e2e profile runs no workers pod (values-e2e.yaml:49), and the
  # workers pod is what runs `lwql:provision` at boot in production — so nothing
  # converges the access model on its own here. This exec stands in for that boot
  # converge; it spawns a second Node process beside the live server, which is why
  # the helm upgrade above raised the app memory limit to give it headroom. The
  # guard logs the refusal before throwing, and selfProvisionAll swallows the
  # throw (so the task still exits 0; `|| true` guards either way).
  local refuse_out
  refuse_out=$(kc exec "$app_pod" -- sh -c 'cd /app/apps/tasks && pnpm run task lwql-provision' 2>&1) || true
  if grep -qiE 'sql mode refused|LwqlSqlModeUnsafeOnClusterError' <<<"$refuse_out"; then
    pass "AC9 guard refuses sql mode on a multi-host cluster"
  else
    fail "expected the AC9 sql-mode cluster refusal in the app log, found none:
$refuse_out"
  fi

  # (c) No SQL-store copy of the restricted user on any replica: the guard aborts
  # before any access-model DDL, so only the rendered users_xml copy exists.
  pods=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||')
  for p in $pods; do
    assert_eq "[$p] no SQL-store copy of langwatch_lwql (guard blocked sql-mode DDL)" \
      "$(ch_query "$p" "SELECT count() FROM system.users WHERE name='langwatch_lwql' AND storage != 'users_xml'")" "0"
  done
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: first upgrade onto rendered LWQL from a pre-LWQL release (AC3)
#
# The real customer-base path at merge: every existing install's FIRST upgrade
# onto this chart version. Before this version there is no render RBAC and no
# LWQL password Secret, and the app Secret carries no LWQL keys. The render Job
# runs as a pre-upgrade hook, which fires BEFORE the main phase — so its RBAC and
# its passwords have to be pre-upgrade hooks too, or the upgrade aborts (missing
# RBAC) or the render fails (LwqlRenderConfigMissingInputError). This suite
# reproduces that exact starting state and asserts the upgrade converges.
#
# Why not install origin/main's chart and upgrade off it: the harness builds ONE
# branch app image and points helm at the working-tree chart; there is no second,
# historical chart to install, and pairing origin/main's chart with a branch-built
# image is a combination that never ships and is untested. The pre-LWQL state is
# three concrete absences (render RBAC, the <release>-lwql-passwords Secret, LWQL
# keys in the app Secret) — deleting exactly those from a fresh install reproduces
# it deterministically, which an origin/main install would not (its state depends
# on whatever LWQL objects that version did or did not create).
# ─────────────────────────────────────────────────────────────────────────────
# @scenario "A first upgrade from a pre-LWQL release provisions the access model on every pod"
test_lwql_upgrade_from_main() {
  sep; info "Suite: first upgrade onto rendered LWQL from a pre-LWQL release (AC3 upgrade path)"

  # Baseline: the install test_lwql_replicas made (chart-managed ClickHouse, 3
  # replicas, same values as this upgrade), back at three pods. Reusing it saves
  # an uninstall and an install; the strip below is what makes it pre-LWQL.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 600
  pass "baseline: three-replica release from test_lwql_replicas is Ready"

  # Strip the release back to a pre-LWQL state: delete the render RBAC and the
  # chart-owned LWQL password Secret. (The app Secret already carries no LWQL keys
  # in this version — they live only in the ${RELEASE}-lwql-passwords Secret — so there is
  # nothing to strip there.) The next `helm upgrade` now hits the same
  # missing-inputs state a real customer's first upgrade does.
  info "Reproducing the pre-LWQL state: deleting render RBAC and the LWQL password Secret"
  kc delete serviceaccount "${RELEASE}-lwql-access-render" --ignore-not-found
  kc delete role "${RELEASE}-lwql-access-render" --ignore-not-found
  kc delete rolebinding "${RELEASE}-lwql-access-render" --ignore-not-found
  kc delete secret "${RELEASE}-lwql-passwords" --ignore-not-found
  # Assert the strip actually removed the objects BEFORE upgrading. If a name here
  # drifts from the chart, `kc delete --ignore-not-found` is a no-op and the
  # objects survive — then the upgrade is not testing the pre-LWQL path at all.
  # These assertions fail loudly in that case instead of passing silently.
  assert_eq "pre-LWQL state: no LWQL password Secret before upgrade" \
    "$(kc get secret ${RELEASE}-lwql-passwords -o name 2>/dev/null || echo missing)" "missing"
  assert_eq "pre-LWQL state: no render ServiceAccount before upgrade" \
    "$(kc get serviceaccount ${RELEASE}-lwql-access-render -o name 2>/dev/null || echo missing)" "missing"
  assert_eq "pre-LWQL state: no render Role before upgrade" \
    "$(kc get role ${RELEASE}-lwql-access-render -o name 2>/dev/null || echo missing)" "missing"
  assert_eq "pre-LWQL state: no render RoleBinding before upgrade" \
    "$(kc get rolebinding ${RELEASE}-lwql-access-render -o name 2>/dev/null || echo missing)" "missing"

  # The first upgrade. --wait-for-jobs so a failed pre-upgrade hook Job fails the
  # upgrade (helm awaits hook Jobs; without the RBAC/password-secret hooks this
  # aborts). Bump the catalog annotation so the StatefulSet rolls and every pod
  # RE-MOUNTS the freshly rendered Secret — proving the upgrade delivered a fresh,
  # working model rather than the pods coasting on the baseline install's mount.
  info "First upgrade onto the rendered LWQL delivery (pre-upgrade hooks must recreate RBAC + passwords)"
  hc upgrade "$RELEASE" "$CHART_DIR" \
    --wait-for-jobs \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    -f "$CHART_DIR/tests/values-e2e-replicas.yaml" \
    --set app.replicaCount=1 \
    --set-string 'clickhouse.podAnnotations.langwatch\.com/lwql-access-catalog=e2e-upgrade' \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade succeeded from a pre-LWQL state"

  # The pre-upgrade hook chain ran: RBAC + password Secret recreated, render Job
  # completed.
  assert_render_job_complete
  assert_eq "pre-upgrade hook recreated the LWQL password Secret" \
    "$(kc get secret ${RELEASE}-lwql-passwords -o name 2>/dev/null || echo missing)" \
    "secret/${RELEASE}-lwql-passwords"

  # Every ClickHouse pod serves the tenant-filtered query with the FRESHLY
  # rendered identity — its password comes from the recreated password Secret, so
  # authenticating with it proves the whole pre-upgrade chain wrote a working
  # model before the pods rolled onto it.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 600
  local app_pod pods p lwql_pw
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")
  pods=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||')
  lwql_pw=$(kc get secret "${RELEASE}-lwql-passwords" \
    -o jsonpath='{.data.LWQL_CLICKHOUSE_PASSWORD}' | base64 -d)

  for p in $pods; do
    assert_eq "[$p] langwatch_lwql delivered as a rendered users_xml user after the first upgrade" \
      "$(ch_query "$p" "SELECT storage FROM system.users WHERE name='langwatch_lwql'")" "users_xml"
    assert_eq "[$p] restricted identity authenticates with the freshly rendered password" \
      "$(kc exec "$p" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" -q 'SELECT 1')" "1"
  done

  local svc_ok=0 svc_try svc_out
  for svc_try in $(seq 1 12); do
    svc_out=$(kc exec "$app_pod" -- curl -s -m 10 \
      -H "X-ClickHouse-User: langwatch_lwql" \
      -H "X-ClickHouse-Key: $lwql_pw" \
      "http://${RELEASE}-clickhouse:8123/" \
      --data-binary "SELECT count() FROM langwatch.lwql_api_key_tenant_map" 2>/dev/null | tr -d ' \r\n')
    if [ "$svc_out" = "0" ]; then svc_ok=$((svc_ok + 1)); fi
  done
  assert_eq "tenant-filtered query succeeds on every hit across three pods after the first upgrade" "$svc_ok" "12"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITES: rendered-mode LWQL reconverges after a provisioning that failed
# Prod: provisioning ran while ClickHouse was not ready (669, or a 30s timeout on
# a terminating replica) and nothing retried, leaving the Postgres-backed views
# over missing `<x>_pg` tables. Both suites end with NO further deploy.
# ─────────────────────────────────────────────────────────────────────────────
# The reconvergence check runs every 5 min with no end (LWQL_RECONVERGENCE_INTERVAL_MS);
# one full interval plus 5 min for pod boots.
LWQL_RECONVERGE_WAIT="${LWQL_RECONVERGE_WAIT:-600}"
LWQL_PG_BASELINE=""

# The PostgreSQL-engine `<x>_pg` tables in the LWQL database, space-separated.
lwql_pg_tables() {
  ch_query "$1" "SELECT name FROM system.tables WHERE database='langwatch' AND engine='PostgreSQL' AND endsWith(name, '_pg') ORDER BY name" \
    | tr '\n' ' ' | sed 's/ *$//'
}

# Runs a Postgres-backed view as the restricted identity on one pod; echoes the answer or the error.
lwql_view_answer() {
  local pod="$1" view="$2" lwql_pw
  lwql_pw=$(kc get secret "${RELEASE}-lwql-passwords" \
    -o jsonpath='{.data.LWQL_CLICKHOUSE_PASSWORD}' | base64 -d)
  kc exec "$pod" -- clickhouse-client --user langwatch_lwql --password "$lwql_pw" \
    -q "SELECT count() FROM langwatch.${view}" 2>&1 | tr -d '\r' | head -3 || true
}

# A healthy baseline: provision synchronously, then record the `_pg` set every later check expects.
record_lwql_pg_baseline() {
  local app_pod ch_pod out
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")
  ch_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-clickhouse")
  if out=$(kc exec "$app_pod" -- sh -c 'cd /app/apps/tasks && pnpm run task lwql-provision' 2>&1); then
    pass "baseline: lwql:provision succeeds on a healthy ClickHouse"
  else
    fail "baseline: lwql:provision failed on a healthy ClickHouse:
$out"
  fi
  LWQL_PG_BASELINE=$(lwql_pg_tables "$ch_pod")
  if grep -qw prompts_pg <<<"$LWQL_PG_BASELINE" && grep -qw topics_pg <<<"$LWQL_PG_BASELINE"; then
    pass "baseline: _pg engine tables provisioned ($(wc -w <<<"$LWQL_PG_BASELINE") tables)"
  else
    fail "baseline: expected prompts_pg and topics_pg among the _pg tables, got '$LWQL_PG_BASELINE'"
  fi
  assert_lwql_postgres_views_answer "baseline"
}

# Every ClickHouse pod carries the whole baseline `_pg` set and answers prompts/topics as langwatch_lwql.
assert_lwql_postgres_views_answer() {
  local when="$1" pods p view answer
  pods=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||')
  for p in $pods; do
    assert_eq "[$p] every _pg engine table exists ($when)" "$(lwql_pg_tables "$p")" "$LWQL_PG_BASELINE"
    for view in prompts topics; do
      answer=$(lwql_view_answer "$p" "$view")
      if [[ "$answer" =~ ^[0-9]+$ ]]; then
        pass "[$p] langwatch_lwql reads Postgres-backed view $view ($when, count=$answer)"
      else
        fail "[$p] langwatch_lwql cannot read Postgres-backed view $view ($when): $answer"
      fi
    done
  done
}

# Drops every `_pg` table: the state a provisioning whose CREATEs never landed leaves behind.
drop_lwql_pg_tables() {
  local ch_pod t answer
  ch_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-clickhouse")
  for t in $LWQL_PG_BASELINE; do
    ch_query "$ch_pod" "SET check_table_dependencies = 0; DROP TABLE IF EXISTS langwatch.${t} SYNC"
  done
  assert_eq "induced: no _pg engine table left" "$(lwql_pg_tables "$ch_pod")" ""
  answer=$(lwql_view_answer "$ch_pod" prompts)
  if grep -q 'prompts_pg' <<<"$answer"; then
    pass "induced: the prompts view fails over its missing prompts_pg table, as in prod"
  else
    fail "induced: expected the prompts view to fail on prompts_pg, got: $answer"
  fi
}

# Polls (no deploy, no exec into the app) until the `_pg` set is back or the budget runs out.
wait_lwql_reconverged() {
  local deadline=$((SECONDS + LWQL_RECONVERGE_WAIT)) ch_pod got=""
  info "Waiting up to ${LWQL_RECONVERGE_WAIT}s for the app to reconverge LWQL on its own"
  while [[ $SECONDS -lt $deadline ]]; do
    ch_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-clickhouse")
    got=$( [[ -n "$ch_pod" ]] && lwql_pg_tables "$ch_pod" 2>/dev/null || true)
    [[ "$got" == "$LWQL_PG_BASELINE" ]] && { pass "app reconverged LWQL after $((SECONDS + LWQL_RECONVERGE_WAIT - deadline))s"; return; }
    sleep 10
  done
  fail "no reconvergence after ${LWQL_RECONVERGE_WAIT}s; _pg tables now: '${got}'"
}

# @scenario "A three-replica deployment reconverges LangWatchQL after provisioning failed during a ClickHouse outage"
test_lwql_replicas_converge_after_failed_provision() {
  sep; info "Suite: LWQL reconverges after a failed provisioning (3 replicas, rendered mode)"

  helm_uninstall
  helm_install --wait-for-jobs \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    -f "$CHART_DIR/tests/values-e2e-replicas.yaml" \
    --set app.replicaCount=1
  pass "helm install (chart-managed ClickHouse, replicas=3)"
  assert_render_job_complete
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 600
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  record_lwql_pg_baseline

  # Induction, deterministic: drop the `_pg` tables, then boot the app while
  # every ClickHouse replica is gone, so whatever the boot provisions fails.
  drop_lwql_pg_tables
  kc scale statefulset "${RELEASE}-clickhouse" --replicas=0
  kc wait --for=delete pod -l "app.kubernetes.io/name=${RELEASE}-clickhouse" --timeout=300s \
    || fail "ClickHouse pods did not go away after scaling to 0"
  pass "induced: ClickHouse unavailable (0 replicas)"
  local restarted_at
  restarted_at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  kc rollout restart "deployment/${RELEASE}-app"
  local attempts=0
  until kc get pod -l "app.kubernetes.io/name=${RELEASE}-app" -o json | jq -e --arg t "$restarted_at" \
      '[.items[] | select(.metadata.creationTimestamp >= $t)
        | select(any(.status.containerStatuses[]?; .state.running != null or .lastState.terminated != null))]
       | length > 0' >/dev/null; do
    sleep 5; attempts=$((attempts + 1))
    [[ $attempts -ge 36 ]] && fail "restarted app pod never started a container while ClickHouse was down"
  done
  # A minute against no ClickHouse: the boot's converge fails, and any check in it fails too.
  sleep 60
  pass "induced: the app booted and provisioned against an unavailable ClickHouse"

  kc scale statefulset "${RELEASE}-clickhouse" --replicas=3
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 600
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 300
  pass "ClickHouse healthy again (3 replicas); no further deploy from here"

  wait_lwql_reconverged
  assert_lwql_postgres_views_answer "after reconvergence"
}

# @scenario "A single-node upgrade that restarts ClickHouse reconverges LangWatchQL"
test_lwql_single_node_upgrade_converges() {
  sep; info "Suite: LWQL reconverges after a single-node upgrade restarts ClickHouse (rendered mode)"

  helm_uninstall
  helm_install --wait-for-jobs \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set app.replicaCount=1
  pass "helm install (chart-managed ClickHouse, 1 replica)"
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 300
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  record_lwql_pg_baseline

  # The `_pg` tables an upgrade's image would newly create start out absent, and
  # the app annotation stands in for that image bump, so the app boots during it.
  drop_lwql_pg_tables
  local ch_uid_before
  ch_uid_before=$(kc get pod "${RELEASE}-clickhouse-0" -o jsonpath='{.metadata.uid}')
  hc upgrade "$RELEASE" "$CHART_DIR" \
    --wait-for-jobs \
    -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set app.replicaCount=1 \
    --set-string 'clickhouse.podAnnotations.langwatch\.com/lwql-access-catalog=e2e-single-node-upgrade' \
    --set-string 'app.pod.annotations.langwatch\.com/e2e-upgrade=single-node' \
    --wait --timeout "${TIMEOUT}s"
  pass "helm upgrade with a catalog-annotation bump"
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-clickhouse" 300
  if [[ "$(kc get pod "${RELEASE}-clickhouse-0" -o jsonpath='{.metadata.uid}')" != "$ch_uid_before" ]]; then
    pass "the upgrade fully restarted the only ClickHouse replica; no further deploy from here"
  else
    fail "the catalog-annotation bump did not restart ClickHouse"
  fi

  wait_lwql_reconverged
  assert_lwql_postgres_views_answer "after the upgrade"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: LangWatchQL tenant isolation on the deployed stack (ADR-200)
# Two projects in two organisations, each with its own traces and key: each key
# counts only its own traces, and a key naming the other project is refused.
# Organisation B copies the seeded rows with new ids, naming only unique columns.
# ─────────────────────────────────────────────────────────────────────────────
LWQL_E2E_ORG_B="e2e-lwql-isolation-org-b"
LWQL_E2E_TEAM_B="e2e-lwql-isolation-team-b"
LWQL_E2E_PROJECT_A="local-dev-project"
LWQL_E2E_PROJECT_B="e2e-lwql-isolation-project-b"

# lwql_post <app-pod> <key> <json-body>: echoes the body, then the status on its own line.
lwql_post() {
  local pod="$1" key="$2" body="$3"
  kc exec "$pod" -- curl -s -w '\n%{http_code}' -X POST http://localhost:5560/api/v1/query \
    -H 'Content-Type: application/json' -H "X-Auth-Token: $key" -d "$body"
}

# lwql_project_key <pg-pod> <project-id>: the legacy key a live project holds, or nothing.
lwql_project_key() {
  printf 'SELECT "apiKey" FROM "Project" WHERE id = %s AND "archivedAt" IS NULL;\n' "'$2'" |
    kc exec -i "$1" -- sh -c 'PGPASSWORD=e2etest psql -U postgres -d langwatch -tA -q'
}

# lwql_trace_count <app-pod> <key>: the key's own LangWatchQL count of traces, or "none".
lwql_trace_count() {
  local reply n
  reply=$(lwql_post "$1" "$2" '{"sql":"SELECT count() AS n FROM traces"}')
  n=$(sed '$d' <<<"$reply" | sed -n 's/.*"n":"\{0,1\}\([0-9][0-9]*\).*/\1/p' | head -1)
  echo "${n:-none}"
}

# send_e2e_traces <app-pod> <key> <prefix> <count>: one collector POST per trace, stamped now
# (a fixed past instant would be born outside the retention window).
send_e2e_traces() {
  local pod="$1" key="$2" prefix="$3" count="$4" i code started_at
  started_at=$(( $(date +%s) * 1000 ))
  for i in $(seq 1 "$count"); do
    code=$(kc exec "$pod" -- curl -s -o /dev/null -w '%{http_code}' \
      -X POST http://localhost:5560/api/collector \
      -H 'Content-Type: application/json' -H "X-Auth-Token: $key" \
      -d "{\"trace_id\":\"${prefix}-${i}\",\"spans\":[{\"type\":\"llm\",\"span_id\":\"${prefix}-span-${i}\",\"trace_id\":\"${prefix}-${i}\",\"name\":\"lwql-isolation\",\"model\":\"gpt-5-mini\",\"input\":{\"type\":\"text\",\"value\":\"hello\"},\"output\":{\"type\":\"text\",\"value\":\"hello back\"},\"timestamps\":{\"started_at\":${started_at},\"finished_at\":$((started_at + 1000))}}]}")
    assert_eq "Collector accepted ${prefix}-${i}" "$code" "200"
  done
}

# @scenario "On a deployed stack, each project's key reads only its own rows"
test_lwql_tenant_isolation() {
  sep; info "Suite: LangWatchQL tenant isolation (two projects, two organisations)"

  local app_pod pg_pod ch_pod
  app_pod=$(ready_pod "app.kubernetes.io/name=${RELEASE}-app")
  pg_pod=$(ready_pod "app.kubernetes.io/component=postgresql")
  ch_pod=$(kc get pods -l "app.kubernetes.io/name=${RELEASE}-clickhouse" -o name | sed 's|^pod/||' | head -1)
  # Generated per run in the legacy project-key shape (`sk-lw-`, no `_`), so no key is ever
  # written into the repository.
  local key_a key_b
  key_a="sk-lw-e2elwqla$(openssl rand -hex 16)"
  key_b="sk-lw-e2elwqlb$(openssl rand -hex 16)"

  info "Seeding organisation A (the static seed)..."
  local seed_out
  seed_out=$(kc exec "$app_pod" -- \
    sh -c "cd /app/apps/tasks && HOME=/tmp LANGWATCH_API_KEY=$key_a pnpm --silent task storage-seed" 2>&1) ||
    { tail -40 <<<"$seed_out" >&2; fail "storage-seed did not seed organisation A"; }
  # A seed that ran nothing still exits 0, so check the row it must have written.
  [[ -n "$(lwql_project_key "$pg_pod" "$LWQL_E2E_PROJECT_A")" ]] ||
    { tail -40 <<<"$seed_out" >&2; fail "storage-seed exited 0 but wrote no ${LWQL_E2E_PROJECT_A}"; }
  pass "Organisation A seeded"

  info "Copying it as organisation B with its own ids and key..."
  kc exec -i "$pg_pod" -- sh -c 'PGPASSWORD=e2etest psql -U postgres -d langwatch -v ON_ERROR_STOP=1 -q' <<SQL \
    || fail "Organisation B could not be created"
BEGIN;
CREATE TEMP TABLE e2e_org AS SELECT * FROM "Organization" WHERE id = 'local-dev-organization';
UPDATE e2e_org SET id = '${LWQL_E2E_ORG_B}', slug = '${LWQL_E2E_ORG_B}', "ssoDomain" = NULL, "stripeCustomerId" = NULL;
INSERT INTO "Organization" SELECT * FROM e2e_org ON CONFLICT DO NOTHING;
CREATE TEMP TABLE e2e_license AS SELECT * FROM "OrganizationLicense" WHERE "organizationId" = 'local-dev-organization';
UPDATE e2e_license SET "organizationId" = '${LWQL_E2E_ORG_B}';
INSERT INTO "OrganizationLicense" SELECT * FROM e2e_license ON CONFLICT DO NOTHING;
CREATE TEMP TABLE e2e_team AS SELECT * FROM "Team" WHERE id = 'local-dev-team';
UPDATE e2e_team SET id = '${LWQL_E2E_TEAM_B}', slug = '${LWQL_E2E_TEAM_B}', "organizationId" = '${LWQL_E2E_ORG_B}';
INSERT INTO "Team" SELECT * FROM e2e_team ON CONFLICT DO NOTHING;
CREATE TEMP TABLE e2e_project AS SELECT * FROM "Project" WHERE id = '${LWQL_E2E_PROJECT_A}';
UPDATE e2e_project SET id = '${LWQL_E2E_PROJECT_B}', slug = '${LWQL_E2E_PROJECT_B}', "apiKey" = '${key_b}', "teamId" = '${LWQL_E2E_TEAM_B}', "lwqlKey" = gen_random_uuid()::text;
INSERT INTO "Project" SELECT * FROM e2e_project ON CONFLICT DO NOTHING;
COMMIT;
SQL
  pass "Organisation B created with project ${LWQL_E2E_PROJECT_B}"

  # B was written straight to Postgres, so no event fills its key-map row and the
  # watch only refills daily; the provision task's backfill writes it now.
  local backfill_out
  backfill_out=$(kc exec "$app_pod" -- sh -c 'cd /app/apps/tasks && pnpm run task lwql-provision' 2>&1) ||
    { tail -40 <<<"$backfill_out" >&2; fail "lwql:provision did not backfill project B's key-map row"; }

  # Send with the keys the projects hold: a seed that kept another key must not read as a
  # collector fault, and an archived or missing project fails here, by name.
  local held_a held_b
  held_a=$(lwql_project_key "$pg_pod" "$LWQL_E2E_PROJECT_A")
  held_b=$(lwql_project_key "$pg_pod" "$LWQL_E2E_PROJECT_B")
  if [[ -z "$held_a" ]]; then
    # Name what Postgres holds, so the next run says why instead of only that.
    printf 'SELECT id, "archivedAt" IS NOT NULL AS archived, left("apiKey", 8) AS key FROM "Project";\n' |
      kc exec -i "$pg_pod" -- sh -c 'PGPASSWORD=e2etest psql -U postgres -d langwatch' >&2 || true
    kc get pods -l app.kubernetes.io/component=postgresql -o name >&2 || true
    fail "Project ${LWQL_E2E_PROJECT_A} has no live key"
  fi
  [[ -n "$held_b" ]] || fail "Project ${LWQL_E2E_PROJECT_B} has no live key"
  [[ "$held_a" == "$key_a" ]] || warn "The seed kept another key on ${LWQL_E2E_PROJECT_A}; using it"
  [[ "$held_b" == "$key_b" ]] || warn "Organisation B's copy holds another key; using it"
  key_a="$held_a"; key_b="$held_b"

  send_e2e_traces "$app_pod" "$key_a" "e2e-lwql-a" 2
  send_e2e_traces "$app_pod" "$key_b" "e2e-lwql-b" 3

  # Ingestion is asynchronous, so wait for both counts rather than sleeping.
  local count_a="none" count_b="none" waited=0
  while (( waited < 300 )); do
    count_a=$(lwql_trace_count "$app_pod" "$key_a")
    count_b=$(lwql_trace_count "$app_pod" "$key_b")
    [[ "$count_a" == "2" && "$count_b" == "3" ]] && break
    sleep 10; waited=$((waited + 10))
  done
  assert_eq "Project B has a key-map row" \
    "$(ch_query "$ch_pod" "SELECT count() > 0 FROM langwatch.lwql_api_key_tenant_map WHERE TenantId = '${LWQL_E2E_PROJECT_B}'")" "1"
  assert_eq "Project A's key counts only its own traces" "$count_a" "2"
  assert_eq "Project B's key counts only its own traces" "$count_b" "3"

  local reply code
  reply=$(lwql_post "$app_pod" "$key_a" \
    "{\"sql\":\"SELECT count() AS n FROM traces\",\"projectId\":\"${LWQL_E2E_PROJECT_B}\"}")
  code=$(tail -n 1 <<<"$reply")
  assert_eq "Project A's key naming project B is refused as not found" "$code" "404"
  if sed '$d' <<<"$reply" | grep 'project_not_found' >/dev/null; then
    pass "Project A's key naming project B is refused with project_not_found"
  else
    fail "Project A's key naming project B: expected project_not_found, got $(sed '$d' <<<"$reply")"
  fi
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Workers health check
# Runs after deploy_app_and_workers and verifies the pod reaches Ready.
# The worker serves one HTTP listener (the metrics port, 2999): /metrics behind
# the bearer gate, and the unauthenticated /healthz the kubelet probes. Reaching
# Ready therefore proves the startupProbe passed, not merely that PID 1 exists.
# ─────────────────────────────────────────────────────────────────────────────
test_workers() {
  sep; info "Suite: workers health check"

  # Workers pod should be ready. This is now a real assertion about the probe:
  # the pod only goes Ready once the startupProbe's HTTP GET succeeds.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-workers" 180
  pass "Workers pod ready"

  # ── the liveness probe contract ─────────────────────────────────────────
  # Regression guard for the CrashLoopBackOff class: probing /metrics instead
  # of /healthz crash-loops BOTH a stock install (production + no
  # METRICS_API_KEY ⇒ no scrape door, 404) and a secretKeyRef
  # install (an httpGet probe cannot read a Secret ⇒ 401). Assert the live
  # Deployment probes the unauthenticated liveness path and carries no
  # credentials, then prove the endpoint really answers that way in-cluster.
  local startup_path liveness_path
  startup_path=$(kc get deploy "${RELEASE}-workers" \
    -o jsonpath='{.spec.template.spec.containers[0].startupProbe.httpGet.path}')
  liveness_path=$(kc get deploy "${RELEASE}-workers" \
    -o jsonpath='{.spec.template.spec.containers[0].livenessProbe.httpGet.path}')
  assert_eq "Workers startupProbe path is /healthz" "$startup_path" "/healthz"
  assert_eq "Workers livenessProbe path is /healthz" "$liveness_path" "/healthz"

  # No bearer token copied out of the Secret into the podspec, where anyone
  # with `get deploy` could read it.
  local probe_headers
  probe_headers=$(kc get deploy "${RELEASE}-workers" \
    -o jsonpath='{.spec.template.spec.containers[0].startupProbe.httpGet.httpHeaders}')
  assert_eq "Workers startupProbe sends no auth header" "$probe_headers" ""

  # Ask the worker the same question the kubelet asks: unauthenticated GET on
  # the liveness path. Asserting "no-samples" alongside the status also pins
  # that the liveness body carries no telemetry.
  assert_eq "Worker /healthz answers 200 unauthenticated, with no telemetry" \
    "$(http_probe "deploy/${RELEASE}-workers" 2999 /healthz)" "200 no-samples"

  # …and confirm WHY the probe cannot use /metrics in this configuration: the
  # e2e release sets no metrics API key, so the process mounts no scrape door.
  # If this ever stops being 404, the constraint that forced /healthz has
  # changed and the probe design should be revisited.
  assert_eq "Worker /metrics fails closed without a key" \
    "$(http_probe "deploy/${RELEASE}-workers" 2999 /metrics)" "404 no-samples"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: metrics collection
# Everything above runs in the chart's DEFAULT metrics configuration, where no
# key is configured — so every live assertion about /metrics so far describes
# the fail-closed branch. The branch an operator actually runs in production
# (a key IS set, and Prometheus scrapes with a bearer) had no live coverage.
#
# This suite installs the two configurations that were only ever template-
# tested and asks, in a real cluster: do both tiers come up, and can metrics
# actually be collected?
#
# See specs/server/metrics-collection.feature.
# ─────────────────────────────────────────────────────────────────────────────
# The key as a plain chart value: runs after deploy_sql_mode_and_metrics_key.
test_metrics_plain_key() {
  sep; info "Suite: metrics collection (key configured)"

  # Both tiers must still converge. Turning the gate on must not cost the
  # workers their startupProbe — the whole point of a credential-free
  # liveness path.
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  pass "App pod ready with metrics enabled"
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-workers" 180
  pass "Workers pod ready with metrics enabled"

  # Liveness must stay credential-free now that a key exists. If configuring a
  # key ever started requiring one from the kubelet, every keyed install would
  # crash-loop — the exact regression this PR exists to prevent.
  assert_eq "Worker /healthz stays unauthenticated once a key is set" \
    "$(http_probe "deploy/${RELEASE}-workers" 2999 /healthz)" "200 no-samples"

  # The gate: no credential and a wrong credential are both refused, and
  # neither leaks samples.
  assert_eq "Worker /metrics rejects an unauthenticated scrape" \
    "$(http_probe_listening "deploy/${RELEASE}-workers" 9464 /metrics)" "401 no-samples"
  assert_eq "Worker /metrics rejects the wrong key" \
    "$(http_probe "deploy/${RELEASE}-workers" 9464 /metrics wrong-key)" \
    "401 no-samples"

  # …and the path Prometheus actually uses: an authenticated scrape really
  # collects samples. This is the assertion the suite exists for.
  assert_eq "Worker /metrics serves samples to an authenticated scrape" \
    "$(http_probe "deploy/${RELEASE}-workers" 9464 /metrics "$METRICS_KEY")" \
    "200 samples"

  # The app tier carries the same gate on its own registry.
  assert_eq "App /metrics rejects an unauthenticated scrape" \
    "$(http_probe_listening "deploy/${RELEASE}-app" 9464 /metrics)" "401 no-samples"
  assert_eq "App /metrics serves samples to an authenticated scrape" \
    "$(http_probe "deploy/${RELEASE}-app" 9464 /metrics "$METRICS_KEY")" \
    "200 samples"

}

# The same key delivered from a Secret: runs after
# deploy_metrics_secret_and_local_fs. Rendering a secretKeyRef correctly is not
# the same as the value arriving in the process. e2e-overlays.sh proves the
# reference renders; only a live install proves the container authenticates.
test_metrics_secret_key() {
  sep; info "Suite: metrics collection (key from a Secret)"

  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-workers" 180
  pass "Workers pod ready with the key delivered from a Secret"

  # The probe still carries nothing — a kubelet httpGet cannot read a Secret,
  # which is precisely why the liveness path must not be gated.
  assert_eq "Worker /healthz stays unauthenticated under secretKeyRef delivery" \
    "$(http_probe "deploy/${RELEASE}-workers" 2999 /healthz)" "200 no-samples"

  # The value really made it out of the Secret and into the auth gate.
  assert_eq "Worker /metrics serves samples using the Secret-delivered key" \
    "$(http_probe_listening "deploy/${RELEASE}-workers" 9464 /metrics "$METRICS_KEY")" \
    "200 samples"

  # The Secret is deliberately left in place: the live release still
  # references it, so deleting it would wedge any restarted pod in
  # CreateContainerConfigError. The namespace teardown reclaims it.
}

# SUITE: upgrade across the Deployment-strategy boundary. The earlier upgrades left app/workers
# with no strategy key; deploy_metrics_secret_and_local_fs first enables local-FS stored objects,
# which flips the strategy to kill-then-start. Its helm upgrade failing breaks every self-hosted
# install that upgrades.
test_upgrade_strategy_boundary() {
  sep; info "Suite: upgrade across the Deployment-strategy boundary"
  pass "helm upgrade succeeded across the strategy boundary (deploy_metrics_secret_and_local_fs)"

  local strategy
  strategy=$(kc get deploy "${RELEASE}-app" -o jsonpath='{.spec.strategy.rollingUpdate.maxSurge}')
  assert_eq "app Deployment strategy is kill-then-start (maxSurge=0)" "$strategy" "0"

  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 180
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-workers" 180
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: cold storage + backup (deploys RustFS as S3, verifies actual I/O)
# ─────────────────────────────────────────────────────────────────────────────
test_cold_storage_and_backup() {
  sep; info "Suite: cold storage + backup (with RustFS S3)"

  # Clean up previous release
  helm_uninstall "$RELEASE"

  # Ensure namespace exists (previous suite may have deleted it)
  kubectl --context "$KUBE_CTX" create namespace "${NAMESPACE}" 2>/dev/null || true

  # Deploy RustFS as an S3-compatible service in the cluster
  info "Deploying RustFS..."
  kc apply -f - <<'RUSTFS_EOF'
apiVersion: v1
kind: Pod
metadata:
  name: rustfs
  labels:
    app: rustfs
spec:
  containers:
    - name: rustfs
      image: rustfs/rustfs:1.0.4
      args: ["server", "/data"]
      env:
        - name: RUSTFS_ROOT_USER
          value: "admin"
        - name: RUSTFS_ROOT_PASSWORD
          value: "adminpass"
      ports:
        - containerPort: 9000
---
apiVersion: v1
kind: Service
metadata:
  name: rustfs
spec:
  selector:
    app: rustfs
  ports:
    - port: 9000
      targetPort: 9000
RUSTFS_EOF

  # Wait for RustFS to be ready
  kc wait pod rustfs --for=condition=Ready --timeout=120s
  pass "RustFS ready"

  # Create the S3 bucket. The amazon/aws-cli image has ENTRYPOINT=aws,
  # so the previous `kubectl run -- sh -c '...'` form was actually running
  # `aws sh -c '...'` and failing with "Invalid choice: sh". The bash
  # `2>/dev/null; echo done` + `|| true` then silently masked the error and
  # falsely reported PASS, leaving the cold-storage suite to fail later
  # when ClickHouse hit the missing bucket. Pass creds via --env, drop
  # the shell wrapper, and let any non-zero exit fail loud (no `|| true`).
  kc run create-bucket --rm -i --restart=Never \
    --image=amazon/aws-cli:2.27.31 \
    --env=AWS_ACCESS_KEY_ID=admin \
    --env=AWS_SECRET_ACCESS_KEY=adminpass \
    -- --endpoint-url http://rustfs:9000 s3 mb s3://clickhouse \
    || fail "S3 bucket creation failed (RustFS unreachable or aws-cli incompatible)"
  pass "S3 bucket created"

  # Install chart with cold storage + backup enabled, pointing at RustFS
  helm_install -f "$CHART_DIR/tests/values-e2e.yaml" \
    --set 'clickhouse.objectStorage.bucket=clickhouse' \
    --set 'clickhouse.objectStorage.region=us-east-1' \
    --set 'clickhouse.objectStorage.endpoint=http://rustfs:9000/clickhouse/' \
    --set 'clickhouse.objectStorage.useEnvironmentCredentials=false' \
    --set 'clickhouse.objectStorage.credentials.secretKeyRef.name=' \
    --set 'clickhouse.cold.enabled=true' \
    --set 'clickhouse.cold.defaultTtlDays=49' \
    --set 'clickhouse.backup.enabled=true' \
    --set-string 'clickhouse.env.S3_ACCESS_KEY=admin' \
    --set-string 'clickhouse.env.S3_SECRET_KEY=adminpass'
  pass "helm install with cold storage + backup"

  local pod="${RELEASE}-clickhouse-0"
  wait_ch_ready "$pod"

  # Verify storage policy exists
  local policy
  policy=$(ch_query "$pod" "SELECT policy_name FROM system.storage_policies WHERE policy_name='local_primary' LIMIT 1")
  assert_eq "Storage policy local_primary" "$policy" "local_primary"

  # Verify object disk exists
  local disk
  disk=$(ch_query "$pod" "SELECT name FROM system.disks WHERE name='object' LIMIT 1")
  assert_eq "Object disk exists" "$disk" "object"

  # Verify backups disk exists
  local bdisk
  bdisk=$(ch_query "$pod" "SELECT name FROM system.disks WHERE name='backups' LIMIT 1")
  assert_eq "Backups disk exists" "$bdisk" "backups"

  # --- Cold storage movement test ---
  info "Testing cold storage data movement..."
  ch_query "$pod" "CREATE TABLE default.cold_test (ts DateTime, msg String) ENGINE=MergeTree() ORDER BY ts TTL ts + INTERVAL 1 SECOND TO VOLUME 'cold' SETTINGS storage_policy='local_primary'"
  ch_query "$pod" "INSERT INTO default.cold_test VALUES ('2020-01-01 00:00:00','old1'),('2020-01-01 00:00:01','old2'),('2020-01-01 00:00:02','old3')"
  ch_query "$pod" "OPTIMIZE TABLE default.cold_test FINAL"
  sleep 3

  local cold_disk
  cold_disk=$(ch_query "$pod" "SELECT disk_name FROM system.parts WHERE table='cold_test' AND active LIMIT 1")
  assert_eq "Parts on cold disk" "$cold_disk" "object"

  local cold_count
  cold_count=$(ch_query "$pod" "SELECT count() FROM default.cold_test")
  assert_eq "Cold data readable" "$cold_count" "3"

  # Recent data must land on the hot disk
  ch_query "$pod" "CREATE TABLE default.hot_test (ts DateTime, msg String) ENGINE=MergeTree() ORDER BY ts TTL ts + INTERVAL 49 DAY TO VOLUME 'cold' SETTINGS storage_policy='local_primary'"
  ch_query "$pod" "INSERT INTO default.hot_test VALUES (now(),'new')"
  local hot_disk
  hot_disk=$(ch_query "$pod" "SELECT disk_name FROM system.parts WHERE table='hot_test' AND active LIMIT 1")
  assert_eq "New parts on hot disk" "$hot_disk" "local"

  # --- Backup + restore test ---
  info "Testing native BACKUP/RESTORE..."
  ch_query "$pod" "CREATE TABLE default.backup_test (ts DateTime, value Int32) ENGINE=MergeTree() ORDER BY ts"
  ch_query "$pod" "INSERT INTO default.backup_test VALUES ('2025-01-01',100),('2025-01-02',200),('2025-01-03',300)"

  ch_query "$pod" "BACKUP DATABASE default TO Disk('backups','e2e-full/')"
  local bstatus
  bstatus=$(ch_query "$pod" "SELECT status FROM system.backups WHERE name LIKE '%e2e-full%' ORDER BY start_time DESC LIMIT 1")
  assert_eq "Backup status" "$bstatus" "BACKUP_CREATED"

  ch_query "$pod" "DROP TABLE default.backup_test SYNC"
  ch_query "$pod" "RESTORE DATABASE default FROM Disk('backups','e2e-full/') SETTINGS allow_non_empty_tables=true"

  local restored
  restored=$(ch_query "$pod" "SELECT sum(value) FROM default.backup_test")
  assert_eq "Restored checksum" "$restored" "600"

  # --- Incremental backup test ---
  ch_query "$pod" "INSERT INTO default.backup_test VALUES ('2025-01-04',400)"
  ch_query "$pod" "BACKUP DATABASE default TO Disk('backups','e2e-incr/') SETTINGS base_backup=Disk('backups','e2e-full/')"

  local incr_status
  incr_status=$(ch_query "$pod" "SELECT status FROM system.backups WHERE name LIKE '%e2e-incr%' ORDER BY start_time DESC LIMIT 1")
  assert_eq "Incremental backup" "$incr_status" "BACKUP_CREATED"

  # Clean up RustFS
  kc delete pod rustfs --force --grace-period=0 2>/dev/null || true
  kc delete svc rustfs 2>/dev/null || true

  helm_uninstall "$RELEASE"
  pass "Cold storage + backup suite passed"
}

# ─────────────────────────────────────────────────────────────────────────────
main() {
  local ch_values="${CHART_DIR}/../clickhouse-serverless/values.yaml"
  setup_kind "$ch_values"

  # Build and load the app image into Kind. Read helm's (multi-KB) output ONCE
  # into a variable, then extract images.app.{repository,tag} — the first
  # repository/tag pair — with here-strings. Piping straight into an early-exit
  # `awk '...exit'`/`head -1` closes the pipe while helm is still writing, and
  # under pipefail the SIGPIPE fails the $(...) and set -e aborts (exit 141).
  local app_repo app_tag app_image values
  values=$(helm show values "$CHART_DIR" 2>/dev/null) || values=""
  app_repo=$(awk '/^ *repository:/{print $2; exit}' <<<"$values")
  app_tag=$(awk '/^ *tag:/{print $2; exit}' <<<"$values")
  app_image="${app_repo}:${app_tag}"
  if ! docker image inspect "$app_image" &>/dev/null 2>&1; then
    local repo_root="${CHART_DIR}/../.."
    if [[ -f "$repo_root/infra/docker/Dockerfile" ]]; then
      info "Building app image: $app_image"
      docker build -t "$app_image" -f "$repo_root/infra/docker/Dockerfile" "$repo_root"
    fi
  fi
  if docker image inspect "$app_image" &>/dev/null 2>&1; then
    info "Loading app image into Kind: $app_image"
    kind load docker-image "$app_image" --name "$CLUSTER_NAME"
  fi
  wait_api

  # `tests/e2e.sh <suite>...` runs only those suites; each must install its own release.
  if [[ $# -gt 0 ]]; then
    local suite
    for suite in "$@"; do
      declare -F "$suite" >/dev/null || fail "unknown suite: $suite"
      "$suite"
    done
    sep; pass "Selected langwatch chart suites passed: $*"
    return
  fi

  # Install, then three upgrades of the main release; suites sharing a deploy
  # run back to back after it. Order matters: values are cumulative.
  test_install
  test_clickhouse
  test_clickhouse_url_secret
  test_postgresql
  test_redis
  test_resources
  record_clickhouse_credentials
  deploy_app_and_workers
  test_app
  test_workers
  test_lwql
  test_lwql_tenant_isolation
  deploy_sql_mode_and_metrics_key
  test_lwql_sql_mode_single_node
  test_metrics_plain_key
  deploy_metrics_secret_and_local_fs
  test_metrics_secret_key
  test_upgrade_strategy_boundary
  test_upgrade
  # Separate releases: each uninstalls what came before.
  test_external_clickhouse
  test_cold_storage_and_backup
  # One three-replica install, then two upgrades on it (AC3, AC9).
  test_lwql_replicas
  test_lwql_upgrade_from_main
  test_lwql_replicas_sql_refused
  # Rendered-mode reconvergence after a failed provisioning; each installs afresh.
  test_lwql_replicas_converge_after_failed_provision
  test_lwql_single_node_upgrade_converges

  sep
  pass "All langwatch chart tests passed"
}

main "$@"

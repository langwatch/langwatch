#!/usr/bin/env bash
# Full-stack E2E tests for the langwatch Helm chart.
#
# Deploys the complete stack (ClickHouse 3-node cluster, app, 2 workers, NLP,
# langevals, PostgreSQL, Redis) to a Kind cluster, seeds the database, sends a
# trace through the collector API, and verifies every service is healthy.
#
# Requirements: kind, helm, kubectl, docker
# Environment:
#   KEEP_CLUSTER=true  — skip Kind cluster deletion on exit (for debugging)
#   CLUSTER_NAME       — Kind cluster name (default: lw-full)
#   TIMEOUT            — helm --wait timeout in seconds (default: 600)
#   SKIP_BUILD=true    — skip image builds (use pre-built images)

set -euo pipefail

CLUSTER_NAME="${CLUSTER_NAME:-lw-full}"
RELEASE="lw"
NAMESPACE="lw-test"
CHART_DIR="$(cd "$(dirname "$0")/.." && pwd)"
REPO_ROOT="${CHART_DIR}/../.."
TIMEOUT="${TIMEOUT:-600}"
KIND_CONFIG="${KIND_CONFIG:-${CHART_DIR}/../lib/kind-config.yaml}"

# Source shared helpers
# shellcheck source=../../lib/test-helpers.sh
source "$(cd "$(dirname "$0")/../../lib" && pwd)/test-helpers.sh"

trap cleanup_cluster EXIT

# ─── Image names ───────────────────────────────────────────────────────────
APP_IMAGE="langwatch/langwatch:local"
NLP_IMAGE="langwatch/langwatch_nlp:local"
LANGEVALS_IMAGE="langwatch/langevals:local"
CH_IMAGE="langwatch/clickhouse-serverless:next"

# ─── Helpers ───────────────────────────────────────────────────────────────
pg_query() {
  local pod="$1" query="$2"
  kc exec "$pod" -- \
    sh -c "PGPASSWORD=e2etest psql -U postgres -d langwatch -t -c \"$query\"" \
    | tr -d ' \n'
}

# ─────────────────────────────────────────────────────────────────────────────
# Build and load all Docker images into Kind
# ─────────────────────────────────────────────────────────────────────────────
build_and_load_images() {
  sep; info "Building and loading images"

  if [[ "${SKIP_BUILD:-false}" != "true" ]]; then
    # ClickHouse
    if ! docker image inspect "$CH_IMAGE" &>/dev/null; then
      info "Building ClickHouse image..."
      make -C "${CHART_DIR}/../clickhouse-serverless" images
    fi

    # App
    if ! docker image inspect "$APP_IMAGE" &>/dev/null; then
      info "Building app image..."
      docker build -t "$APP_IMAGE" -f "$REPO_ROOT/infra/docker/Dockerfile" "$REPO_ROOT"
    fi

    # NLP
    if ! docker image inspect "$NLP_IMAGE" &>/dev/null; then
      info "Building NLP image..."
      docker build -t "$NLP_IMAGE" -f "$REPO_ROOT/infra/docker/Dockerfile.go-services" --target nlp "$REPO_ROOT"
    fi

    # Langevals
    if ! docker image inspect "$LANGEVALS_IMAGE" &>/dev/null; then
      info "Building langevals image..."
      docker build -t "$LANGEVALS_IMAGE" -f "$REPO_ROOT/infra/docker/Dockerfile.langevals" "$REPO_ROOT"
    fi
  else
    info "SKIP_BUILD=true — using pre-built images"
  fi

  info "Loading images into Kind..."
  for img in "$CH_IMAGE" "$APP_IMAGE" "$NLP_IMAGE" "$LANGEVALS_IMAGE"; do
    if docker image inspect "$img" &>/dev/null; then
      kind load docker-image "$img" --name "$CLUSTER_NAME"
    else
      fail "Image $img not found — build it first or unset SKIP_BUILD"
    fi
  done
  pass "All images loaded into Kind"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Deploy full stack
# ─────────────────────────────────────────────────────────────────────────────
test_deploy() {
  sep; info "Suite: full-stack deployment"

  helm_install -f "$CHART_DIR/tests/values-e2e-full.yaml"
  pass "helm install (full stack)"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Pod health — verify every pod is running
# ─────────────────────────────────────────────────────────────────────────────
test_pod_health() {
  sep; info "Suite: pod health"

  # ClickHouse — 3 pods (replicated cluster with Keeper)
  for i in 0 1 2; do
    wait_ch_ready "${RELEASE}-clickhouse-${i}" 300
  done
  pass "ClickHouse cluster ready (3 pods)"

  # PostgreSQL
  wait_pod_ready "app.kubernetes.io/component=postgresql" 120
  pass "PostgreSQL pod ready"

  # Redis
  wait_pod_ready "app.kubernetes.io/component=redis" 120
  pass "Redis pod ready"

  # App
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-app" 300
  pass "App pod ready"

  # Workers (2 replicas)
  local worker_count=0 attempts=0
  while [[ "$worker_count" -lt 2 ]] && [[ $attempts -lt 60 ]]; do
    worker_count=$(kc get pods \
      -l "app.kubernetes.io/name=${RELEASE}-workers" \
      -o jsonpath='{range .items[*]}{.status.conditions[?(@.type=="Ready")].status}{"\n"}{end}' 2>/dev/null \
      | grep -c "True" || echo "0")
    if [[ "$worker_count" -lt 2 ]]; then
      sleep 5; attempts=$((attempts + 1))
    fi
  done
  assert_eq "Workers ready" "$worker_count" "2"

  # NLP
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-langwatch-nlp" 300
  pass "NLP pod ready"

  # Langevals
  wait_pod_ready "app.kubernetes.io/name=${RELEASE}-langevals" 300
  pass "Langevals pod ready"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: ClickHouse URL secret — verify secret structure and app connectivity
# ─────────────────────────────────────────────────────────────────────────────
test_clickhouse_url_secret() {
  sep; info "Suite: ClickHouse URL secret"

  local secret_name="${RELEASE}-clickhouse"

  # Secret exists
  kc get secret "$secret_name" &>/dev/null \
    && pass "Secret $secret_name exists" \
    || fail "Secret $secret_name missing"

  # All three keys present
  for key in password clusterSecret url; do
    local val
    val=$(kc get secret "$secret_name" -o jsonpath="{.data.${key}}" 2>/dev/null)
    if [[ -n "$val" ]]; then
      pass "Key '$key' present"
    else
      fail "Key '$key' missing"
    fi
  done

  # URL embeds the correct password
  local pw url
  pw=$(kc get secret "$secret_name" -o jsonpath='{.data.password}' | base64 -d)
  url=$(kc get secret "$secret_name" -o jsonpath='{.data.url}' | base64 -d)
  echo "$url" | grep -F "$pw" >/dev/null \
    && pass "URL contains password" \
    || fail "URL missing password: $url"
  echo "$url" | grep -F "${RELEASE}-clickhouse:8123" >/dev/null \
    && pass "URL targets chart-managed CH service" \
    || fail "URL wrong host: $url"

  # App deployment references secret via secretKeyRef, not inline value
  local ref_name ref_key
  ref_name=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].valueFrom.secretKeyRef.name}')
  ref_key=$(kc get deployment "${RELEASE}-app" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="CLICKHOUSE_URL")].valueFrom.secretKeyRef.key}')
  assert_eq "secretKeyRef.name" "$ref_name" "$secret_name"
  assert_eq "secretKeyRef.key" "$ref_key" "url"

  # Functional: app pod can query ClickHouse through the URL
  local app_pod
  app_pod=$(kc get pod \
    -l "app.kubernetes.io/name=${RELEASE}-app" \
    -o jsonpath='{.items[0].metadata.name}')

  # Read CLICKHOUSE_URL from the pod environment and curl it
  local ch_result
  ch_result=$(kc exec "$app_pod" -- \
    sh -c 'curl -sf "$CLICKHOUSE_URL/?query=SELECT+1"' 2>/dev/null | tr -d '[:space:]')
  assert_eq "App can query CH via URL secret" "$ch_result" "1"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Service health — verify health endpoints and basic connectivity
# ─────────────────────────────────────────────────────────────────────────────
test_service_health() {
  sep; info "Suite: service health endpoints"

  local app_pod
  app_pod=$(kc get pod \
    -l "app.kubernetes.io/name=${RELEASE}-app" \
    -o jsonpath='{.items[0].metadata.name}')

  # App /api/health → 204
  local http_code
  http_code=$(kc exec "$app_pod" -- \
    curl -sf -o /dev/null -w '%{http_code}' http://localhost:5560/api/health)
  assert_eq "App /api/health → 204" "$http_code" "204"

  # NLP /healthz via service (Go-only nlpgo serves /healthz, not the legacy /health)
  http_code=$(kc exec "$app_pod" -- \
    curl -sf -o /dev/null -w '%{http_code}' \
    "http://${RELEASE}-langwatch-nlp:5561/healthz")
  assert_eq "NLP /healthz → 200" "$http_code" "200"

  # Langevals /healthcheck via service
  http_code=$(kc exec "$app_pod" -- \
    curl -sf -o /dev/null -w '%{http_code}' \
    "http://${RELEASE}-langevals:5562/healthcheck")
  assert_eq "Langevals /healthcheck → 200" "$http_code" "200"

  # ClickHouse — query each replica
  for i in 0 1 2; do
    assert_eq "ClickHouse-${i} SELECT 1" \
      "$(ch_query "${RELEASE}-clickhouse-${i}" 'SELECT 1')" "1"
  done

  # PostgreSQL
  local pg_pod
  pg_pod=$(kc get pod \
    -l "app.kubernetes.io/component=postgresql" \
    -o jsonpath='{.items[0].metadata.name}')
  assert_eq "PostgreSQL SELECT 1" "$(pg_query "$pg_pod" 'SELECT 1')" "1"

  # Redis
  local redis_pod
  redis_pod=$(kc get pod \
    -l "app.kubernetes.io/component=redis" \
    -o jsonpath='{.items[0].metadata.name}')
  local pong
  pong=$(kc exec "$redis_pod" -- redis-cli ping)
  assert_eq "Redis PING → PONG" "$pong" "PONG"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: API integration — seed database and send a trace
# ─────────────────────────────────────────────────────────────────────────────
test_api() {
  sep; info "Suite: API integration"

  local app_pod
  app_pod=$(kc get pod \
    -l "app.kubernetes.io/name=${RELEASE}-app" \
    -o jsonpath='{.items[0].metadata.name}')

  # Seed org + project via prisma (HOME=/tmp for read-only rootfs)
  local api_key="e2e-full-stack-test-key"
  info "Seeding database..."
  kc exec "$app_pod" -- \
    sh -c "cd /app/packages/prisma-client && HOME=/tmp LANGWATCH_API_KEY=$api_key pnpm run db:seed"
  pass "Database seeded (org + project)"

  # Send a trace to the collector API
  info "Sending trace to collector..."
  local http_code
  http_code=$(kc exec "$app_pod" -- \
    curl -s -o /dev/null -w '%{http_code}' \
    -X POST http://localhost:5560/api/collector \
    -H 'Content-Type: application/json' \
    -H "X-Auth-Token: $api_key" \
    -d '{"trace_id":"e2e-full-trace-001","spans":[{"type":"llm","span_id":"e2e-full-span-001","trace_id":"e2e-full-trace-001","name":"e2e-full-stack-test","model":"gpt-5-mini","input":{"type":"text","value":"hello from full-stack e2e"},"output":{"type":"text","value":"hello back"},"timestamps":{"started_at":1700000000000,"finished_at":1700000001000}}]}')
  assert_eq "Collector accepted trace" "$http_code" "200"
}

# ─────────────────────────────────────────────────────────────────────────────
# SUITE: Log health — scan pod logs for fatal errors
# ─────────────────────────────────────────────────────────────────────────────
test_logs() {
  sep; info "Suite: log health check"

  # Pattern: truly fatal signals only (avoid false positives from normal warnings)
  local fatal_re='FATAL|panic:|SIGSEGV|unhandledRejection'

  check_logs() {
    local label="$1" selector="$2"
    for pod in $(kc get pods -l "$selector" -o jsonpath='{.items[*].metadata.name}'); do
      if kc logs "$pod" --tail=200 2>&1 | grep -Ei "$fatal_re" >/dev/null; then
        warn "$label ($pod) logs contain potential errors:"
        kc logs "$pod" --tail=200 2>&1 | grep -Ei "$fatal_re" | head -5
        fail "$label ($pod) has fatal log entries"
      else
        pass "$label ($pod) logs clean"
      fi
    done
  }

  check_logs "App"      "app.kubernetes.io/name=${RELEASE}-app"
  check_logs "Workers"  "app.kubernetes.io/name=${RELEASE}-workers"
  check_logs "NLP"      "app.kubernetes.io/name=${RELEASE}-langwatch-nlp"
  check_logs "Langevals" "app.kubernetes.io/name=${RELEASE}-langevals"
}

# ─────────────────────────────────────────────────────────────────────────────
main() {
  setup_kind
  build_and_load_images
  wait_api

  test_deploy
  test_pod_health
  test_clickhouse_url_secret
  test_service_health
  test_api
  test_logs

  sep
  pass "All full-stack E2E tests passed"
}

main "$@"

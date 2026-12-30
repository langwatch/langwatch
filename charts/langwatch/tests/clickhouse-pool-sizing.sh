#!/usr/bin/env bash

set -euo pipefail

cd "$(dirname "$0")/.."

failures=0

render_component() {
  local component="$1"
  shift
  helm template lw . \
    --set autogen.enabled=true \
    --set app.dataplane.enabled=true \
    --set langyagent.chartManaged=false \
    "$@" | awk \
    -v source="langwatch/templates/${component}/deployment.yaml" '
      $0 == "# Source: " source { printing=1; next }
      printing && /^# Source:/ { printing=0 }
      printing { print }
    '
}

env_value() {
  local block="$1" name="$2"
  awk -v name="$name" '
    $0 ~ "name: " name "$" { found=1; next }
    found && /value:/ { gsub(/"/, "", $2); print $2; exit }
  ' <<<"$block"
}

expect_env() {
  local label="$1" block="$2" name="$3" want="$4" got
  got=$(env_value "$block" "$name")
  if [ "$got" = "$want" ]; then
    echo "ok   [$label] $name=$got"
    return
  fi

  echo "FAIL [$label] $name=${got:-<absent>}, expected $want"
  failures=$((failures + 1))
}

default_app=$(render_component app)
default_worker=$(render_component workers)
expect_env "default app fleet" "$default_app" CLICKHOUSE_CLIENT_REPLICAS 2
expect_env "default worker fleet" "$default_worker" CLICKHOUSE_CLIENT_REPLICAS 2
expect_env "default nodes" "$default_app" CLICKHOUSE_SERVER_NODES 1
# @scenario "The Helm chart sizes the bound from the bundled ClickHouse's own limit"
# Verifies: the chart-managed image allows 25 queries per core, at most 200 (2 cores by default)
test_managed_budget_follows_the_image() {
  expect_env "default budget" "$default_app" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES 50

  local cpu_budget cpu sized
  for cpu_budget in "1:25" "500m:25" "1500m:50" "4:100" "16:200"; do
    cpu="${cpu_budget%%:*}"
    sized=$(render_component app --set-string clickhouse.cpu="$cpu")
    expect_env "managed cpu $cpu" "$sized" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES "${cpu_budget##*:}"
  done
}
test_managed_budget_follows_the_image

managed=$(render_component app \
  --set app.replicaCount=3 \
  --set workers.replicaCount=4 \
  --set clickhouse.replicas=3 \
  --set clickhouse.env.MAX_CONCURRENT_QUERIES=240 \
  --set clickhouse.client.maxOpenConnections=12)
expect_env "managed fleet" "$managed" CLICKHOUSE_CLIENT_REPLICAS 7
expect_env "managed nodes" "$managed" CLICKHOUSE_SERVER_NODES 3
expect_env "managed budget" "$managed" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES 240
expect_env "managed override" "$managed" CLICKHOUSE_MAX_OPEN_CONNECTIONS 12

external=$(render_component app \
  --set app.replicaCount=2 \
  --set workers.replicaCount=0 \
  --set clickhouse.chartManaged=false \
  --set-string clickhouse.external.url.value=http://clickhouse:8123/langwatch \
  --set clickhouse.external.serverNodes=5 \
  --set clickhouse.external.serverMaxConcurrentQueries=700)
expect_env "external fleet" "$external" CLICKHOUSE_CLIENT_REPLICAS 2
expect_env "external nodes" "$external" CLICKHOUSE_SERVER_NODES 5
expect_env "external budget" "$external" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES 700

if [ "$failures" -ne 0 ]; then
  exit 1
fi

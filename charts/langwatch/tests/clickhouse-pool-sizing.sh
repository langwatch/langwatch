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
# One app, one worker, a surge pod for each (Kubernetes' 25%, rounded up) and the upgrade task.
expect_env "default app fleet" "$default_app" CLICKHOUSE_CLIENT_REPLICAS 5
expect_env "default worker fleet" "$default_worker" CLICKHOUSE_CLIENT_REPLICAS 5

# On local-filesystem storage the chart renders maxSurge 0 itself, so there is no surge pod.
local_fs=$(render_component app --set app.dataplane.enabled=false)
expect_env "local filesystem fleet" "$local_fs" CLICKHOUSE_CLIENT_REPLICAS 3

# With workers disabled each app pod runs its own worker, and so does each surge pod.
combined=$(render_component app --set workers.enabled=false)
expect_env "workers disabled fleet" "$combined" CLICKHOUSE_CLIENT_REPLICAS 5

expect_env "default nodes" "$default_app" CLICKHOUSE_SERVER_NODES 1
# The bundled image's own cap at the default 2 CPUs: min(2 * 25, 200).
expect_env "default budget" "$default_app" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES 50

for cpu_case in "4:100" "1500m:50" "500m:25" "16:200"; do
  cpu="${cpu_case%%:*}"
  want="${cpu_case##*:}"
  sized=$(render_component app --set-string clickhouse.cpu="$cpu")
  expect_env "managed cpu $cpu" "$sized" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES "$want"
done

surging=$(render_component app \
  --set app.replicaCount=4 \
  --set workers.replicaCount=2 \
  --set app.deployment.strategy.type=RollingUpdate \
  --set-string app.deployment.strategy.rollingUpdate.maxSurge=25% \
  --set workers.deployment.strategy.type=RollingUpdate \
  --set workers.deployment.strategy.rollingUpdate.maxSurge=2)
# 4 app + 1 surge (25% of 4), 2 workers + 2 surge, and the upgrade task.
expect_env "surging fleet" "$surging" CLICKHOUSE_CLIENT_REPLICAS 10

# No maxSurge is Kubernetes' 25%, rounded up: 4 app + 1, 2 workers + 1, and the upgrade task.
unset_surge=$(render_component app \
  --set app.replicaCount=4 \
  --set workers.replicaCount=2 \
  --set app.deployment.strategy.type=RollingUpdate)
expect_env "unset maxSurge fleet" "$unset_surge" CLICKHOUSE_CLIENT_REPLICAS 9

recreating=$(render_component app \
  --set app.deployment.strategy.type=Recreate)
# The recreated app has no surge pod; the worker still has one.
expect_env "recreate fleet" "$recreating" CLICKHOUSE_CLIENT_REPLICAS 4

managed=$(render_component app \
  --set app.replicaCount=3 \
  --set workers.replicaCount=4 \
  --set clickhouse.replicas=3 \
  --set clickhouse.env.MAX_CONCURRENT_QUERIES=240 \
  --set clickhouse.client.maxOpenConnections=12)
expect_env "managed fleet" "$managed" CLICKHOUSE_CLIENT_REPLICAS 10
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
expect_env "external fleet" "$external" CLICKHOUSE_CLIENT_REPLICAS 4
expect_env "external nodes" "$external" CLICKHOUSE_SERVER_NODES 5
expect_env "external budget" "$external" CLICKHOUSE_SERVER_MAX_CONCURRENT_QUERIES 700

if [ "$failures" -ne 0 ]; then
  exit 1
fi

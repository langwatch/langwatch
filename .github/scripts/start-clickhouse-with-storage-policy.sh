#!/usr/bin/env bash
# Starts a ClickHouse container with a custom storage policy loaded at startup.
# The storage policy (local_primary) uses hot+cold local disks, which must be
# configured before the server starts — SYSTEM RELOAD CONFIG cannot add policies.
set -euo pipefail

CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD:?CLICKHOUSE_PASSWORD is required; there is no default}"

# ---------------------------------------------------------------------------
# Step 1: Write storage policy config
# ---------------------------------------------------------------------------
# Note: Storage policies can only be loaded at server startup, not via SYSTEM RELOAD CONFIG
# Each disk must have a unique name AND path - we define 'hot' and 'cold' disks with different paths
cat > /tmp/storage_policy.xml << 'EOF'
<clickhouse>
    <custom_settings_prefixes>custom_,SQL_</custom_settings_prefixes>
    <storage_configuration>
        <disks>
            <hot>
                <path>/var/lib/clickhouse/hot/</path>
            </hot>
            <cold>
                <path>/var/lib/clickhouse/cold/</path>
            </cold>
        </disks>
        <policies>
            <local_primary>
                <volumes>
                    <hot>
                        <disk>hot</disk>
                    </hot>
                    <cold>
                        <disk>cold</disk>
                    </cold>
                </volumes>
            </local_primary>
        </policies>
    </storage_configuration>
</clickhouse>
EOF

# The clickhouse-serverless image's default-profile pins (25.10 query behaviour
# on 26.8), mounted from the file the image embeds, so CI runs what it ships.
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROFILE_PINS="$REPO_ROOT/infra/clickhouse-serverless/internal/render/profile-pins.yaml"
if [ ! -r "$PROFILE_PINS" ]; then
  echo "ClickHouse profile pins not found at $PROFILE_PINS" >&2
  exit 1
fi

# ---------------------------------------------------------------------------
# Step 2: Start ClickHouse container with config mounted (loads at startup)
# ---------------------------------------------------------------------------
# Pinned to match the local testcontainers version (globalSetup.ts). The
# previous `:latest` tag silently moved to 26.6.1 on 2026-07-10 and broke the
# simulation_runs batch-history window query (boundary row dropped from a
# multi-part partition on a fresh table) — a CH regression, not a code change.
# Bump both this pin and globalSetup.ts together, deliberately.
IMAGE=clickhouse/clickhouse-server:26.8.36.3
for _ in 1 2 3; do docker pull -q "$IMAGE" && break; sleep 5; done
docker run -d \
  --name clickhouse \
  --network host \
  -e CLICKHOUSE_DB=default \
  -e CLICKHOUSE_USER=default \
  -e CLICKHOUSE_PASSWORD="${CLICKHOUSE_PASSWORD}" \
  -e CLICKHOUSE_DEFAULT_ACCESS_MANAGEMENT=1 \
  -v /tmp/storage_policy.xml:/etc/clickhouse-server/config.d/storage_policy.xml:ro \
  -v "$PROFILE_PINS":/etc/clickhouse-server/users.d/zz-langwatch-profile-pins.yaml:ro \
  "$IMAGE"

# ---------------------------------------------------------------------------
# Step 3: Readiness loop — wait for ClickHouse HTTP interface to respond
# ---------------------------------------------------------------------------
echo "Waiting for ClickHouse to be ready..."
READY=0
for i in $(seq 1 60); do
  set +e
  curl -sf "http://localhost:8123/?user=default&password=${CLICKHOUSE_PASSWORD}" -d "SELECT 1" >/dev/null 2>&1
  CURL_EXIT=$?
  set -e
  if [ $CURL_EXIT -eq 0 ]; then
    echo "ClickHouse is ready"
    READY=1
    break
  fi
  echo "Attempt $i: Waiting for ClickHouse... (curl exit $CURL_EXIT)"
  sleep 1
done

if [ "$READY" -eq 0 ]; then
  echo "ClickHouse failed to become ready — container logs:" >&2
  docker logs clickhouse >&2 || true
  exit 1
fi

# ---------------------------------------------------------------------------
# Step 4: Verify storage policy is available (retry loop — policy may take a
# moment to appear even after the server reports ready)
# ---------------------------------------------------------------------------
echo "Verifying storage policy..."
VERIFIED=0
for i in $(seq 1 30); do
  set +e
  RESPONSE="$(curl -sf "http://localhost:8123/?user=default&password=${CLICKHOUSE_PASSWORD}" \
    -d "SELECT policy_name, volume_name, disks FROM system.storage_policies WHERE policy_name = 'local_primary'" \
    2>/dev/null)"
  CURL_EXIT=$?
  set -e
  if [ $CURL_EXIT -eq 0 ] && printf '%s' "$RESPONSE" | grep -qE '^local_primary[[:space:]]'; then
    echo "Storage policy 'local_primary' verified"
    VERIFIED=1
    break
  fi
  echo "Attempt $i: verifying storage policy... (curl exit $CURL_EXIT)"
  sleep 1
done

if [ "$VERIFIED" -eq 0 ]; then
  echo "Storage policy 'local_primary' failed to become available — container logs:" >&2
  docker logs clickhouse >&2 || true
  exit 1
fi

echo "ClickHouse started successfully with storage policy 'local_primary'"

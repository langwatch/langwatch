#!/usr/bin/env bash
# Exercise the real renderer and comparison with a body-only change (ADR-159).
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
base="$scratch/base"
head="$scratch/head"
steps=packages/upgrade/releases/image/code-steps.json
process=modules/analytics/process
for tree in "$base" "$head"; do
  mkdir -p "$tree/.github/scripts" "$tree/${steps%/*}"
  cp "$root/.github/scripts/render-lwql-views.ts" "$tree/.github/scripts/"
done

# Keep the checkout read-only. Exclude events exactly on the declaration boundary
# in the head copy, leaving the view name and columns unchanged.
ln -s "$root/modules" "$base/modules"
mkdir -p "$head/$process"
cp -R "$root/$process/src" "$root/$process/package.json" "$head/$process/"
ln -s "$root/$process/node_modules" "$head/$process/node_modules"
ln -s "$root/node_modules" "$head/node_modules"
cd "$head"
catalog="$process/src/rules/lwql-view-catalog.rules.ts"
sed -i '/declared.*TimeUnixMs.*<=.*TimeUnixMs/s/ <= / < /' "$catalog"
if cmp -s "$root/$catalog" "$catalog"; then
  echo "Expected to change the coding_session_events join" >&2
  exit 1
fi

step() {
  jq -n --arg id "$1" --arg mode "$2" --arg owner "$3" \
    '[{id: $id, mode: $mode, owner: $owner, kind: "data", description: "Fixture refresh"}]'
}

check() {
  node --experimental-transform-types "$root/.github/scripts/check-lwql-views.ts" "$base"
}

expect_rejection() {
  if check > "$scratch/output" 2>&1; then
    echo "Unexpected acceptance: $1" >&2
    exit 1
  fi
  # A broken import, invalid manifest or renderer error must not count as a rejection.
  if ! grep -Fq 'Error: LWQL view SQL changed: coding_session_events.' "$scratch/output"; then
    echo "Missing coding_session_events rejection: $1" >&2
    exit 1
  fi
}

old=analytics:reprovision-lwql-old
fresh=analytics:reprovision-lwql-new
step "$old" blocking analytics > "$base/$steps"
echo '[]' > "$steps"
expect_rejection "no refresh"
step "$old" blocking analytics > "$steps"
expect_rejection "reused id"
step "$fresh" background analytics > "$steps"
expect_rejection "background refresh"
step "$fresh" blocking evaluation > "$steps"
expect_rejection "wrong owner"
step analytics:unrelated blocking analytics > "$steps"
expect_rejection "unrelated blocking step"
step "$fresh" blocking analytics > "$steps"
check | grep -F 'Changed: coding_session_events.'

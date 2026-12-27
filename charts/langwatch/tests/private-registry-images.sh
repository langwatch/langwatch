#!/usr/bin/env bash
#
# Renders the chart with every image pointed at one private registry and every
# optional workload on, and fails on any image that still names another registry:
# a cluster without internet cannot start that pod.
#
# Usage (from charts/langwatch):
#   helm dependency build .
#   ./tests/private-registry-images.sh

set -euo pipefail

cd "$(dirname "$0")/.."

readonly REGISTRY="registry.example.com/mirror"

images_of() {
  helm template lw . --is-upgrade "$@" -f tests/values-private-registry.yaml |
    grep -oE '^[[:space:]]*(- )?image:[[:space:]]*[^[:space:]]+' |
    sed -E 's/.*image:[[:space:]]*//; s/"//g' | sort -u
}

# @scenario "Every chart image can come from a private registry"
test_every_image_comes_from_the_registry() {
  local on off images outside name
  # Two assignments, so a render that fails ends the script.
  on="$(images_of --set autogen.enabled=true)"
  off="$(images_of -f tests/values-autogen-off.yaml)"
  images="$(printf '%s\n%s\n' "$on" "$off" | sort -u)"

  # An empty or partial render would pass without checking anything.
  for name in langwatch langwatch_nlp langevals pii-redaction-model ai-gateway langyagent \
    clickhouse-serverless postgres redis k8s curl prometheus prometheus-config-reloader; do
    if ! grep -q "^${REGISTRY}/${name}[:@]" <<<"$images"; then
      echo "FAIL: ${name} was not rendered, so this test did not check it" >&2
      exit 1
    fi
  done

  if outside="$(grep -v "^${REGISTRY}/" <<<"$images")"; then
    echo "FAIL: these images cannot come from a private registry:" >&2
    echo "$outside" >&2
    exit 1
  fi

  echo "PASS: all $(wc -l <<<"$images" | tr -d ' ') images come from ${REGISTRY}"
}

test_every_image_comes_from_the_registry

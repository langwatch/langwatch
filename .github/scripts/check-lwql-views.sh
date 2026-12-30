#!/usr/bin/env bash
# Compare the checked-out merge result with the main it was built on (ADR-159).
set -euo pipefail
shopt -s nullglob

base=${1:?expected a base commit}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

# Keep workspace imports on their own revision, including table declarations and
# markers. Reuse only third-party dependencies from the checks job's pnpm install.
git archive "$base" packages 'modules/*/contract/*' modules/analytics/process |
  tar -x -C "$scratch"
mkdir -p "$scratch/node_modules/@langwatch"
for manifest in "$scratch"/{packages/*,modules/*/contract,modules/analytics/process}/package.json; do
  dir=${manifest%/*}
  name=$(jq -r .name "$manifest")
  if [[ $name == @langwatch/* ]]; then
    ln -s "$dir" "$scratch/node_modules/$name"
  fi
  installed="$PWD/${dir#"$scratch"/}/node_modules"
  deps=()
  for dep in "$installed"/*; do
    if [[ ${dep##*/} != @langwatch ]]; then deps+=("$dep"); fi
  done
  if (( ${#deps[@]} )); then
    mkdir -p "$dir/node_modules"
    ln -s "${deps[@]}" "$dir/node_modules/"
  fi
done

mkdir -p "$scratch/.github/scripts"
cp .github/scripts/render-lwql-views.ts "$scratch/.github/scripts/"
node --experimental-transform-types .github/scripts/check-lwql-views.ts "$scratch"

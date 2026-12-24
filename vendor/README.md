# Vendor Directory

Holds a dependency as a tarball only when the workspace needs a build that is
not on npm yet.

Vendored now: `langwatch-scenario-1.8.3-dev.otel3.tgz`
(sha256 `d2559425b022100142a507ca9397947efb451d89fc8bb86d60538e25eae6ce5e`),
scenario 1.8.2 moved to OpenTelemetry JS 3.x (langwatch/scenario#1059 at
`2308c266`). Published 1.8.2 still runs OpenTelemetry JS 2.x, which cannot
share a process with this repository's SDK. Point back at npm once that PR
ships.

## Vendoring an unreleased build

1. In the source repo, set a prerelease version in `/javascript/package.json`
   without committing it, run `pnpm buildpack`, and copy the `.tgz` here.
2. Point the `@langwatch/scenario` catalog entry and the two `overrides` lines
   in `pnpm-workspace.yaml` at `file:./vendor/<tarball>` and its version. Every
   consumer uses `catalog:`, so that is the only edit.
3. `pnpm install`, then commit the tarball and the lockfile together.
4. Once the version is on npm, point those lines back at it and delete the
   tarball, so the same code is not vendored twice.

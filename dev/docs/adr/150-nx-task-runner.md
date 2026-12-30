# ADR-150: Nx as the workspace task runner

**Date:** 2026-09-18

**Status:** Accepted

## Context

The repository is a single pnpm workspace of 209 packages (ADR-076). Every
package declares the same two scripts — `typecheck` (a `tsc -b` over composite
project references) and `test` (`vitest run`) — and packages resolve each other
through `exports` entries whose `default` condition points at TypeScript
source, not at build output. A dependency's source is therefore an input to its
dependents' tests directly, with no build step in between.

Nothing orchestrated those scripts. Three mechanisms stood in for a task
runner, each with a different failure mode:

- `pnpm -r --filter <globs> test` fans out over every package and re-runs all
  of them on every invocation. There is no memory of what already passed, so an
  unchanged package is re-tested for as long as the workspace exists.
- The root `typecheck` is one `tsc -b` across the whole project graph. It holds
  2.3–3.5 GiB and every core for the duration, which is why it is routed
  through haven's slot queue in agent shells: the cost is not the type checking
  but that the unit of work is the entire workspace, always.
- CI names the packages to test by hand. `langwatch-app-ci.yml` carries roughly
  forty `pnpm --filter <package> run test` steps, added one at a time as
  packages appeared. The list is maintained by memory; a package added without
  a step is silently untested, and a package whose dependency changed is tested
  only if someone remembered to list it.

All three share one gap: nothing in the repository knows which packages a
change actually reaches. The dependency graph exists — it is the `workspace:*`
edges in 209 package.json files — but no tool reads it to decide what to run.

## Decision

We will adopt Nx as the workspace task runner, configured to read the pnpm
workspace it already has rather than to restructure it.

Nx infers its projects from `pnpm-workspace.yaml` and its targets from the
`scripts` block of each package.json. No package gains a `project.json`, no
script is rewritten as an Nx executor, and no generator owns scaffolding —
`modules/catalogue.json` and `pnpm generate:modules` remain how a module is
installed. The whole configuration is one `nx.json` at the root declaring
cache inputs, outputs and target ordering.

Task inputs are declared so that the cache is correct for a source-resolving
workspace. `typecheck` and `test` both take `["default", "^production"]`: a
package's own files and the non-test files of every package it depends on
(`production` is `default` minus `*.test.*` and the vitest configs; `__tests__`
helpers stay, because `./testing` exports reach them). This is the
property that matters here — because tests import dependency source directly,
a cache keyed only on the package's own files would replay a stale pass after
a dependency changed underneath it. `typecheck` declares its emitted files as
globs and depends on `^typecheck` (both amended 2026-09-30, see "cache
correctness"), so a shared reference is built once, before its dependents,
rather than by several parallel `tsc -b` at once.

`test:integration` is left uncached deliberately. Those suites read Postgres,
ClickHouse and Redis, and their result is a function of datastore state that no
input declaration describes. A cache over them would key on code alone and
replay a pass that the data no longer supports.

The existing root scripts are unchanged. `test`, `typecheck`, `lint`, `build`
and every `dev:*` entry keep the exact filter sets that CI, haven and the
documentation already invoke. Nx is added beside them as `test:all`,
`test:affected`, `build:affected`,
`lint:changed` and `graph`. (`typecheck:all` and `typecheck:affected` were removed 2026-10-10: one `tsc` per
project re-checks each dependency closure, 16-35s a package. The root `typecheck`
is one incremental `tsc -b`; one package is `pnpm --filter <pkg> typecheck`.)

Oxlint is a per-project `lint` target and type-aware oxlint a `lint:types` one
(amended 2026-09-30). `dev/nx/lint-plugin.mjs` infers `lint` for every workspace
member and `lint:types` for every TypeScript one;
`lint` takes `["default", "^production", "lintGlobals"]`, where `lintGlobals` also names
what the cross-file rules read outside a project (`modules/catalogue.json`, module
`package.json` files, the published OpenAPI document, the plugin config; the manifests and
the document in part, amendment 2026-12-01), so editing what they read
re-lints every project and editing a file re-lints its project and dependents.
The root `pnpm lint` is `dev/nx/lint.mjs`: `nx run-many -t lint` plus one oxlint run over
the files outside every project. A project with a `lint` script of its own (the
architecture enforcer, the SDK's eslint) keeps it, because Nx lets a package.json script
outrank a plugin; the runner excludes those two from the target and the outside-files run
covers them. `lint:types --changed` and CI's PR step run `nx affected` (`--files` from the
working copy and branch, or `--base`); a changed-only run misses a finding that
only appears when an unrelated file changes and no input above names it.

`lint:types` takes the same inputs and no `^typecheck`: workspace imports resolve
to source through `exports` and tsgolint follows project references to their source,
so a dependency's emitted `.d.ts` is never read (measured: a corrupted
`packages/time/dist/index.d.ts` left `egress`'s findings unchanged). The
root `lint` is not type-aware. The architecture enforcer's own `lint` script reads
the whole tree, so it is never cached: its own project's files cannot describe
its result.

## Rationale / Trade-offs

Nx was configured in its inferred-target mode rather than its project-oriented
mode. The alternative — a `project.json` per package with Nx executors
replacing the scripts — would have put Nx in charge of how packages are
described, which is territory this repository has already spoken for: the
feature-layout grammar, the architecture-enforcer's policy registry and the
module catalogue each define part of what a package is and where its files go.
A second system describing the same packages would be a second authority, and
the first thing it would disagree with is the linter, which CLAUDE.md names as
the truth. Inferred targets avoid the question entirely: the package.json
scripts remain the definition of what a package can do, and Nx only decides
when to run them and whether it may skip.

Keeping the old root scripts is a deliberate cost. It means two ways to run the
tests exist, and the filter sets can drift apart. The alternative was to
repoint `test` at `nx run-many -t test`, which does not mean the same thing:
the current root `test` covers `packages/`, `modules/`, and the enterprise
modules and composition packages, and deliberately excludes the applications,
the SDK and the e2e suites. Silently widening it would have changed what
`pnpm test` means for everyone mid-branch. The cutover is a separate decision
with a separate blast radius, and it should be made against a green tree.

The cache is local-only. No Nx Cloud account is configured and `nxCloudId` is
absent, so nothing about this change sends source or task metadata anywhere.
Remote caching is a later decision with its own trade-offs.

## Consequences

Repeated work stops being repeated. A cached package test replays in
approximately 20 ms against approximately 6 s to run it, and the replay is
correct across dependency edges: touching a dependency's source invalidates its
dependents and restoring it restores the hit.

CI gains the ability to stop naming packages by hand. `nx affected -t test`
derives the same list from the graph, which closes the gap where a new package
or a changed dependency is silently untested. This ADR does not make that
change — the forty-odd steps in `langwatch-app-ci.yml` are still the list CI
runs — but it is now a deletion rather than a rewrite.

The workspace-wide `tsc -b` stops being the only way to type check. Because
`typecheck` is per-package, ordered and cached, an incremental run touches only
what a change reached, rather than holding the whole graph in one compiler
process. The root `typecheck` script and its slot-queue routing are unchanged
for the full cold build, where one `tsc -b` is still the cheaper shape.

`.nx/cache` and `.nx/workspace-data` are machine-local derived state and are
git-ignored. `.nxignore` keeps nested agent worktrees under `.claude/worktrees`
out of the graph; they are separate checkouts carrying their own package.json
files, and without the exclusion Nx reads them as projects of this workspace.

## Amendment, 2026-09-30: one cache for every checkout, and what makes it trustworthy

**The cache is already shared.** Nx 23 keeps one cache and its index per user
and workspace identity, at `~/.nx/<id>/{cache,databases}`, so every worktree of
this repository reads and writes the same entries. `.nx/cache` in a checkout is
only the fallback when `~/.nx` cannot be written. Nothing sets the location:
`NX_CACHE_DIRECTORY`, `NX_WORKSPACE_DATA_DIRECTORY` or a `cacheDirectory` in
`nx.json` each turn sharing off and leave the index per checkout, so a second
worktree misses on entries the first wrote. haven's overlay pins that it emits
none of them (`TestOverlayLeavesNxCacheLocationToNx`), except for an untrusted
checkout, which gets a private cache and no daemon
(`TestOverlayGivesUntrustedCheckoutAPrivateNxCache`). `maxCacheSize` caps the
shared cache at 10 GB, least recently used first. `.claude/settings.json`
already grants the agent sandbox `~/.nx`.

**Prepare reads the cache.** The two slow, declarable steps of preparing a
checkout are Nx targets with honest inputs and outputs:

- `@langwatch/prisma-client:prisma:generate`: the schema, `prisma.config.ts`
  and the table-catalogue script in; `src/generated` and `src/table-catalogue.ts`
  out. `start:prepare:files` runs it through `nx run`.
- `build` for the SDK, the MCP server, `ksuid` and `mail`. The SDK's build
  copies files from outside its package (the evaluator catalogue, the trace
  schemas, the skills, the OpenAPI document, the redaction sources), so its
  entry in `targetDefaults` names each of them and treats
  `src/internal/generated` as output, not input. `pnpm ensure:built` is one
  `nx run-many -t build` over those four (amended 2026-10-10: Nx is the only
  build cache). The Go `ensure-built`, its content stamp and its lock are gone;
  a cache hit costs about 2 s of Nx run time, 5 to 6 s with pnpm and the graph.
  CI's prepare-generated-files action restores only the Nx cache; its second
  cache, keyed by a hand-written file list, had drifted from these inputs.

`generate:modules`, the two Langy generators and the evaluator-catalogue copy
stay uncached: each costs less than an Nx task's own start-up, and
`generate:modules` belongs to no project that could carry the target.

**The trust precondition.** A cached result is only as good as the graph edges
behind it: an import the graph does not know about is an input nobody hashed.
`langwatch/package-boundaries` refuses both ways of making one, at error: a
relative import that escapes its package (`packageEscape`, `unownedEscape`) and
an `@langwatch/*` import its `package.json` does not declare
(`undeclaredDependency`). A cached pass is trusted on that basis and no other.

## Amendment, 2026-09-30: builds go through Nx, Go included

**Every build is a cached Nx `build` target.** The JS builds keep their
package.json scripts; `targetDefaults.build` gives each its real outputs. The
three consoles Go embeds (`haven-web`, `idpsim-web`, `mailsim-web`) write
outside their project, to the `web/dist` their Go package embeds, so each has a
filtered entry naming that directory. `scenario-child` hashes `EMIT_META`,
which adds files to its output. Builds hash `node --version`.

**Go is inferred, not declared.** `dev/nx/go-plugin.mjs` makes every
`cmd/<name>` main package (plus `infra/clickhouse-serverless/cmd/*`) a project
whose `build` is `go build -o .bin/<name>/<name> ./cmd/<name>`, and each module
`go.work` uses a project (see "no project owns the root"). Named input `go` is
every file in the project, so a `//go:embed` file is always hashed, plus
`go.work`, `go.work.sum`, every workspace module's `go.mod`/`go.sum` (the
workspace picks one version of each dependency across all of them), `go
version` and the `GOOS`, `GOARCH`, `CGO_ENABLED`, `GOFLAGS` and `GOEXPERIMENT`
env. A `build` hashes `goBuild` (that without `_test.go`) for itself and every
project it depends on. A miss costs one incremental `go build`. `haven` and
`service` also depend on the consoles they embed, build them first and hash
their output. A new binary that embeds
a console must be added to the plugin's `consoles` map. `@nx-go/nx-go` and
`@naxodev/gonx` model one module per project with no mains inside it; these
modules hold several mains each, so a short plugin fits better.

`test:go` is not cached. Go's test cache already records every file and
environment variable a test reads, which no Nx input declaration can match,
and several suites read the working tree. `lint:go` is cached (sources,
`.golangci.yml`, and the Makefile that pins the linter).

**Where Go stays on `go`.** A cache hit costs about 1.5 s with the daemon and
4-7 s without; a `go build` no-op costs about 1.4 s and `go run` from Go's
executable cache about 0.4 s (indicative, busy machine). So the hot paths keep
Go's own cache: `devscripts.sh` (`go run`), `make service` (`go run`, which
also avoids concurrent restores overwriting a running binary), and
`make service-watch` (air owns the rebuild loop). `make haven` and
`make haven-web` go through Nx.

**The lockfile no longer busts every cache.** A `nx:run-script` target without
an `externalDependencies` input hashes every external package, and
`sharedGlobals` named `pnpm-lock.yaml` outright, so any lockfile change missed
every task. `dev/nx/npm-deps-plugin.mjs` now gives each workspace member a
`npmDeps` named input: every package it declares, plus the runtime
dependencies of every workspace package it reaches, each named by the exact
node Nx holds for the installed version (bare when hoisted or unique, else
`name@version`; a bare name with several versions makes Nx pick one at random
per run). Nx hashes each with its transitive closure. Every JS target default
takes `npmDeps` plus its root-installed tool (`typescript`, `vitest`,
`oxlint`), and the lockfile is gone from `sharedGlobals`. Nx hashes a pnpm v9
node by name and version, so a republished tarball under the same version is
not seen. `pluginsConfig["@nx/js"]` sets `projectsAffectedByDependencyUpdates`
to `auto` and keeps `analyzeSourceFiles` off, as it was.

## Amendment, 2026-09-30: charts, generators and repo-wide builds

**Helm is inferred.** `dev/nx/helm-plugin.mjs` makes one project per
`charts/*/Chart.yaml`, named `chart-<dir>` (`langwatch` is the SDK's name). Each
has cached `helm:deps` (repositories added, `helm dependency build`, output
`charts/`), `helm:lint` and `helm:template` (`--set autogen.enabled=true`, the
flags the chart workflows use). Inputs are the chart directory without its
built `charts/`, plus `helm version --short`; the umbrella also hashes its three
leaf charts and depends on them. Without helm the targets fail with an install
hint. `helm package`, `push` and the release workflows stay as they are.

**Generators are cached targets.** `generate:langy-skills`,
`generate:feature-map`, `generate:setup-skill-bodies` and the SDK's
`generate` (openapi types, feature map, evaluators) each declare exact inputs and
outputs in `nx.json`.
`start:prepare:files` is `ensure:ai-gateway-secrets` and `generate:modules`
(never cached: secrets, and a Go run that is already fast) followed by one
`nx run-many` over them and `prisma:generate`.

**Repo-wide builds live on `workspace`** (`dev/nx/workspace-plugin.mjs`): `build:types` is `tsc -b tsconfig.build.json`, its inputs
and outputs read from the solution's references so `sync:references` keeps
them true; it depends on the SDK build because the referenced packages import
its declarations. `lint:rules` (semgrep) and `test:scripts` (bats) run the
Makefile recipes, as `lint:go` does; `herrgen` is a target of `go-tools`. The
Makefile targets of the same names call Nx.

## Amendment, 2026-09-30: cache correctness

**Two targets never own one directory.** A directory output is wiped on restore
and captures whatever else sits in it, so a `typecheck` hit on `mail` deleted
the `dist/index.js` its `build` wrote. `typecheck` outputs are globs over what
`tsc -b` emits (`*.d.ts`, `*.d.ts.map`, `*.tsbuildinfo`, `*.json` under `dist`);
`build` outputs `dist` minus typecheck's files (a negated entry makes a restore
leave the rest alone). The seven projects with both targets whose emits differ
from those defaults (the SDK, `mail`, `ksuid`, the apps, `langyworker`) have
filtered entries naming each target's files.

**The graph stays acyclic, devDependencies included.** Nx draws an edge for
every workspace dependency, devDependencies too, and refuses a task graph with a
cycle. The `cycles` policy counts devDependencies for the same reason, so the
cycle that once made `^typecheck` unusable fails lint rather than Nx.

## Amendment, 2026-09-30: no project owns the root

**No Go module at the root.** The root module is four, `cmd`, `pkg`,
`services` and `tools` (import paths unchanged), tied by `go.work` to the SDK
and the ClickHouse operator; each go.mod keeps a `replace` per in-repo module
for builds without the workspace. Each module is project `go-<dir>` (`test:go`
and `lint:go` run inside it; `go-tools` also has `herrgen`). The plugin's
`createDependencies` draws an edge for each in-repo `require` in a go.mod and
each in-repo import in a main, so a `pkg` change reaches everything, a
`services` change reaches `tools` (thuishaven bundles the simulators), `cmd`
and the binaries importing either, and a `tools` change leaves `service` alone.
The module graph is acyclic: `pkg` imports nothing in-repo, so the types the
customer trace bridge shares with the gateway live in `pkg/aitrace`, aliased
by `services/aigateway/domain`. A `README.md`, lockfile or `.github/` change
touches no Go project, because none is rooted at `.` and no Go input names
them. `workspace` stays at `dev/nx`; its `lint:rules` hashes the whole tree, so
any change reaches it, and nothing depends on it. The root carries no project.

## References

- Related ADRs: [076](./076-single-pnpm-workspace.md) (single pnpm workspace),
  [143](./143-formatting.md)
- Configuration: `nx.json`, `.nxignore`

## Amendment, 2026-09-30: tests that read outside their package declare it

A package's `test` inputs cover its own files and its dependencies' production
files. A test that reads a file outside both (docs, skills, a chart, a Go tree,
every module for a whole-tree walk) would replay a stale green when that file
changed. Each such reader declares the globs in the `reads` table in
`dev/nx/test-reads-plugin.mjs`, keyed by package name; the plugin exposes them
as the `testReads` named input that `test` and `test:unit` take, so adding a
reader is one row. The rows come from tracing real test runs, not from guessing.
A suite that walks the whole source tree gets no row: it runs as the uncached `test:repo` target (`vitest.repo.config.ts`).

CI keeps the table true: `package-suites` loads `dev/nx/test-reads-hook.cjs` into the suites a
change reaches, and `.github/scripts/check-test-reads.ts` fails the leg with the row to add.
`@langwatch/test-harness` runs `git ls-files` over every tracked file, so its
`test` is `cache: false`.

## Amendment, 2026-10-05: lint as parallel processes, and one type-aware gate

**Lint split (Alex).** oxlint runs its native rules and a JavaScript plugin one
after the other in one process and holds each file's buffers while the plugin's
single thread catches up. The rules now sit in three disjoint configs:
`.oxlintrc.native.jsonc`, `.oxlintrc.plugin.jsonc` (the langwatch plugin) and
`.oxlintrc.types.jsonc` (the type-aware rules only, named one by one, the
correctness tier off). `.oxlintrc.jsonc` extends all three for the editor,
`pnpm lint:fix` and the Nx targets; the native config is extended last because
the last `categories` wins, and the root keeps `ignorePatterns` because `extends`
does not carry them. `pnpm lint` (`dev/nx/lint.mjs`) runs native and plugin as two
parallel processes over the tree; `--changed` and `--base` narrow both to the
changed files (the tree when a `lintGlobals` file changed; only `--types` keeps dependants). It no
longer runs the per-project `lint` target: cold, that was 213 to 280 s against
about 35 s whole-tree; the `lint` and `lint:types` targets stay for cached
per-project runs.

**CI type-aware gate (Alex).** CI runs `pnpm lint:types` (`dev/nx/lint.mjs
--types`; `--base` on a PR, everything on a push or a global lint input change)
in place of `nx affected -t lint:types`: one type-aware process over the projects
parses each shared dependency once, where one process per project re-parsed it
237 times. CI restores no Nx cache, so per-project caching bought it nothing, and
its prepare-generated-files step covers the target's `^build` and
`^prisma:generate`. The native and plugin processes run beside it over the same
projects.

**One unused-directive check.** Every config keeps
`reportUnusedDisableDirectives`, so each process reports each directive its own
rules did not use. The runner keeps a report only when every process made it; a
per-rule report ("from `<rule>`") also stands where another process found the
whole directive unused (`packages/oxlint-rules/src/unused-directives.mjs`). Plain
`pnpm lint` has no type-aware process, so a directive naming only type-aware
rules reads as unused there, as it did before the split.

Measured on a frozen `git archive` copy, 4 shared cores; findings byte-identical
(52 plain, 740 type-aware, unused directives included):

| run                                           | wall          | user          | sys         | peak RSS      |
| --------------------------------------------- | ------------- | ------------- | ----------- | ------------- |
| plain, one process, full config (median of 3) | 34.2 s        | 49.7 s        | 20.6 s      | 3.4 GB        |
| plain, native + plugin (median of 3)          | 36.0 s        | 54.1 s        | 6.3 s       | 1.1 GB        |
| native alone / plugin alone                   | 17.1 / 34.0 s | 19.0 / 29.2 s | 5.9 / 2.3 s | 0.8 / 0.25 GB |
| per-project `pnpm lint`, no Nx overhead       | 280 s         | 314 s         | 141 s       | 1.9 GB        |
| `--types`, one process, full config           | 357 s         | 399 s         | 44 s        | 11.9 GB       |
| `--types`, native + plugin + types            | 330 s         | 397 s         | 31 s        | 8.2 GB        |

The plain run's wall is the plugin process's: its one JavaScript thread is the
bottleneck, so the split buys memory and system time there, not wall.

## Amendment, 2026-10-10: correctness fixes

`typecheck` is one target, `workspace:typecheck` (the root `tsc -b`, uncached: its
tsbuildinfo is the incremental cache); `defaultProject` makes a bare `nx typecheck`
run it and `pnpm typecheck` calls it. The per-project `typecheck` targetDefaults are
gone, and haven's `--affected` typecheck runs the same root check. `build:types` owns
declarations only (`*.d.ts`, maps, build info; a project with its own `build`, ksuid,
keeps its `.d.ts`), and `lint:types` depends on it. `test` and `test:unit` hash the
three `LANGWATCH_TEST_*_URL` variables, so a run that skipped its datastore legs is
not replayed once one is set. `pnpm-workspace.yaml` leaves `sharedGlobals`: catalog
and override edits reach `npmDeps` through the lockfile. `production` also drops
`*.spec.*`, `*.stories.*` and `tsconfig.test.json`; `__tests__` stays, because five
packages export fixtures from it. Nx 23.2 has no task-level affected
(`NX_LEGACY_AFFECTED` is ignored), but legacy affected already selects the readers of
`{workspaceRoot}` inputs, so CI's global-input guard only adds the root tsconfigs and
`dev/nx`, and now gates the plain lint step as well as the type-aware one.

## Amendment, 2026-10-10: `nx sync` writes the project references

**The Go reference sync is gone.** `tools/devscripts/syncreferences.go` (the
`sync-references` subcommand), its golden tests, the architecture-enforcer
`declaration-project-references` policy and the derive half of its
`tsconfig-references.ts` are deleted (the workspace-member reader three other
policies use is now `workspace/workspace-members.ts`). `pnpm sync:references` runs `nx sync`; the
`@nx/js:typescript-sync` generator writes every reference between packages from
the Nx project graph, `workspace:typecheck` names it in `syncGenerators` (so
`pnpm typecheck` syncs first; `sync.applyChanges` is on), and CI runs
`nx sync:check` where the policy ran. Only the sync is adopted: no
`@nx/js/typescript` plugin, so no inferred per-project `typecheck` or `build`.

**The layout is Nx's.** Every package's `tsconfig.json` is a composite
container (`files: []`, `include: []`, `noEmit: false`) that keeps the compiler
options its configs extend and references them: `tsconfig.build.json`, the
declaration producer everywhere, and `tsconfig.test.json` (sources and tests,
referencing only `./tsconfig.build.json`); a package with no build config has
`tsconfig.app.json` instead. `runtimeTsConfigFileNames` is those two names, so
each build or app config references its dependencies' build configs (every
dependency kind, devDependencies included) and the root `tsconfig.json`
references every container. A JavaScript-emitting build moved aside to
`tsconfig.js.json` (`packages/mail`, `services/langyworker`); mail's declaration
config took the name. The cyclic web group (`dev/tsconfig.web-declarations.json`)
is dissolved into eleven ordinary producers; no member depends on another, and
the `langwatch-declaration-source` export condition stays as a source locator.
Mail's container references `./preview/tsconfig.json`, so the root's
`langwatchExtraReferences` is gone. Cycle dropping went with the Go tool: it
dropped no edge, TypeScript reports a cycle (TS6202) and §17 refuses peer cycles.
`build:types` builds `modules/*/contract/tsconfig.build.json` by glob and the
generated root `tsconfig.build.json` is deleted; `dev/nx/workspace-plugin.mjs`
is keyed on `nx.json`. `dev/scripts/nx-sync-codemod.mjs` did the reshape and is
idempotent, so a merge that brings old-shape packages can run it again.

**TypeScript 6 for the generator only.** It calls `ts.sys`, `readConfigFile`
and `parseJsonConfigFileContent`, which TypeScript 7's root export lacks; pnpm
`packageExtensions` gives `@nx/js` its own `typescript@6.0.3`, and the root
`tsc` stays 7.0.2.

**Escape hatch.** A dependency whose reference would be wrong is opted out in
the dependent's runtime config with `nx.sync.ignoredDependencies`:
`modules/langy/browser` ignores `@langwatch/skills`, which it reads files from
but which emits no declarations.

## Amendment, 2026-10-13: an outside input makes the project affected

`nx show projects --affected` marks a project touched when a changed file matches
any `{workspaceRoot}/...` input of any of its targets, cached or not, and then
marks every dependant too. A `reads` row or a target input that names
`modules/**` therefore pulls a package and its whole dependant tree into every
module change: one process-only change in #8655 reached 70 projects, 63 of them
through the design system. A suite or target that reads the whole tree is
uncached and names no outside input: the whole-tree suites of the design system
and the authz, entitlement, identity, workflow and stored-object process
packages run as `test:repo`, and `build:storybook` (whose adoption counts grep
every source tree) is `cache: false`. The same change now reaches 8 projects.
The architecture enforcer keeps its whole-tree row: nothing depends on it, so it
costs only its own run.

## Amendment, 2026-10-21: CI's package suites replay through Nx

`package-suites` ran every suite through `pnpm run`, so CI never used the `test`
cache this ADR built: each push reran about 130 runner-minutes of suites a
change had not touched. `test` and `test:unit` now run as
`nx run-many --excludeTaskDependencies` (the job builds dependencies first);
`test:integration` and `test:browser` stay on pnpm, uncached. The job keeps its
own cache, `.nx/suites`, apart from the build cache, so it holds only test
results: one per shard, saved by main and same-repository pull requests (one
copy kept). A re-push splits the same way and replays its unchanged suites. A
shard whose split changed restores a partial match and runs the rest.

## Amendment, 2026-11-26: a remote cache in our own S3 bucket

The cache is no longer local-only. ADR-206 adds an Nx remote cache in a private
S3 bucket in the lw-dev AWS account, shared by CI and laptops, with namespaces
that decide what main trusts. Nx Cloud is still not configured and `nxCloudId`
is still absent, so nothing sends source or task metadata to Nx.

## Amendment, 2026-11-27: typecheck and lint replay from the cache

With the remote cache in place, the uncached root checks were the slowest part of
CI's `checks` job: `workspace:typecheck` ran on every push (37 to 119 s on pull
requests) and `pnpm lint:types` ran oxlint outside Nx (250 to 400 s). Both now
replay a run whose inputs Nx has seen.

`workspace:typecheck` (and `typecheck:src`) is `cache: true`. Its inputs are every
file tsc can read (`*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,json}` outside `.claude` and
`.nx`), the lockfile, and the sources of the files its dependencies generate (the
Prisma schema, `skills/`, the SDK's `copy-types.sh`, `LANGWATCH_SKILLS_RENDER`). It never hashes dist contents
(`dependentTasksOutputFiles`): CI restores an older dist snapshot before the
typecheck, so a hash over dist differs on every run and never hits.
Its outputs are the declarations, maps and build info of every project the root
solution reaches, as globs (the `build:types` rule: a project with its own
`build` keeps its `.d.ts`), so a hit leaves the same files a run would. On a miss
the tsbuildinfo is still the incremental cache.

`dev/nx/lint.mjs` resolves its scope (the changed files, or the projects a change
reached) and runs `workspace:lint:tree` with that scope as arguments, which Nx
hashes with the whole tree. A type-aware scope past half
the projects widens to all of them: it costs about the same, and the full scope is
the one main runs, so main replays a pull request's result on the same tree.
`pnpm lint:changed` stays direct: it lints the working tree of a laptop.

## Amendment, 2026-11-27: typecheck and type-aware lint per project

The root targets of the amendment above hashed the whole tree, so every code push missed both and
CI's `checks` job paid the full run (about 1.5 min typecheck, 4 to 6 min type-aware
lint). Both are per project again, ordered by the graph and cached.

`typecheck` is each package's own `typecheck` script (`tsc -b` over its container
tsconfig.json). `dev/nx/typecheck-plugin.mjs` adds what Nx needs to the script target
without replacing it: `cache`, `dependsOn: ["^typecheck"]` plus the project's own
generators (`prisma:generate`, the langy and evaluator generators) and, for a package
whose `types` its build writes (the SDK, ksuid, mail, the MCP server, webhook-verify),
its `build`. Inputs are the project's own files (`default` minus Markdown), `npmDeps`,
`typescript`, and the `.ts`/`.json` files the tasks it depends on emitted
(`dependentTasksOutputFiles`, transitive): every dependency's declarations under `dist`,
plus the generated sources of the project itself and of the dependencies tsc reads from
source, never their sources. A dependency with a declaration build reaches its dependants
only through its `dist`: the SDK build writes its CLI's bundle of skills and the feature
map into `src/internal/generated`, and hashing those made every package that reaches the
SDK (through observability and vitest-config, about 258 of 273) miss on a skills edit
(amended 2026-11-30). A dependency's body change that keeps its `.d.ts` leaves
every dependant's hash unchanged. Three inputs cover what tsc reads outside that: the
configs a project's own configs extend from outside it (`tsconfig.emit.json`,
`tsconfig.base.json`), the `production` files of every dependency with no
declaration build (no `tsconfig.build.json`, `types` not built), which tsc reads from
source, and every committed `.d.ts` of every dependency. tsc never copies an input
declaration file to `dist`, so a dependant reads it in place: the MCP server exports
`src/config.d.ts` as its types, and the analytics contract's `dist` imports its
committed vega-lite validator declarations (amended 2026-11-30). Every export of a
package with a declaration build names `types` its build writes: an export whose source
the build excludes (a test fixture) has no `dist` file, so tsc falls back to the source,
which no dependant hashes; a unit test refuses that. That walk follows a dependency's runtime dependencies only. A file a project's
configs map in from outside it through `paths`, `include` or `files` (apps/ui reads
`packages/browser-types`) is the project's `tsconfigReads` named input, which `lint:types`
hashes too. Outputs are the
declaration globs of the 2026-09-30 amendment per project, plus build info outside dist
(apps/docs `.tsbuild`).

The 2026-10-10 removal measured 16 to 35 s per package on TypeScript 5. On TypeScript 7
a package checks in 0.1 to 2.5 s cold, so the per-project run on a full miss costs
about what the root `tsc -b` did, and Nx runs four at a time. `tsc -b` in a package
still walks its references, but `^typecheck` has built them, so the walk only reads
their build info. `pnpm typecheck` is `nx run-many -t typecheck`; `pnpm typecheck:src`
stays the root build without test programs, cached on the tree.

CI's `checks` job no longer restores a dist snapshot from an older run. Every declaration
on its runner comes from an Nx run or replay, so a dependant hashes the same files whichever
snapshot a run picked; with the snapshot, typecheck missed 172 of 283 tasks on a push that
touched no TypeScript project, because the stale-dist drop had wiped 167 restored dists.

Until 2026-12-28 the nightly workflow's `uncached-checks` job runs the full typecheck and
type-aware lint on the default branch with no Nx cache; a failure there that the cached run
did not have is a key missing an input. From that date it skips and warns it can be deleted.

`lint:types` is cached per project on `default`, `^production` and `lintGlobals` (the
plugin rules read dependency sources and the globals; the globals include `dev/nx/lint.mjs`
and the executor). One process per project was
slower than the tree on a full miss (8 min 48 s against about 6 min in CI): each tsgolint
process rebuilds its dependencies' programs. So its executor (`dev/nx/executors`) is a
batch one: Nx replays every project it can and hands the rest to one `dev/nx/lint.mjs
--resolved --types` run, whose report it splits back by the project owning each file. The
target has no task dependency, because Nx forms one batch per set of ready tasks and a
`dependsOn` would split the run by dependency level. `pnpm lint:types` runs only the
`lint:types` targets (amendment 2026-11-30); `--base` no longer narrows it, the cache does.
Plain `pnpm lint` stays the tree target: one project
at a time it took 280 s against 36 s for the tree (2026-10-05 table), and a miss of the
tree run costs about 25 s.

## Amendment, 2026-11-30: type-aware lint runs no typecheck first

`pnpm lint:types` ran every `typecheck` before the `lint:types` targets, and after a
failed typecheck it linted with `--skip-nx-cache`. Both assumed tsgolint reads the
declarations typecheck emits. It does not: through the project references `nx sync`
writes, it reads each workspace dependency's source. Measured: with every typecheck
`dist` removed (267 projects; only the five `build` outputs left), a probe config of
seven type-sensitive rules (`no-unsafe-*`, `strict-boolean-expressions`,
`no-unnecessary-condition`, `no-floating-promises`) gave the same 9,387 findings over
twenty module projects as with them present. Removing `packages/eventing/dist` left a
`no-floating-promises` finding on one of its async exports in place.

So `pnpm lint:types` runs only `nx run-many -t lint:types`, the cache key stays the
sources (`default`, `^production`), and the CI `lint-types` job no longer reruns the
typecheck the `typecheck` job already gates. In CI that step took 2 min 38 s to 3 min
46 s whenever typecheck missed (runs 46188620841, 46391369959, 46396820816) and about
16 s when it replayed.

## Amendment, 2026-12-01: lint globals hash what the rules read

Of the last 300 commits on main (2026-11-18 to 2026-12-01), 56 changed a `lintGlobals`
file and so re-linted every project: 40 touched a module `package.json`, 17 the OpenAPI
document. Most changed nothing a rule reads from another project, so two inputs narrow:

- **Module manifests** are Nx JSON inputs without `dependencies`, `devDependencies`,
  `scripts` and `description`. Across projects the rules read `name` and the keys of
  `exports` (`modulePackages`). `package-boundaries` reads dependency names only from the
  linted file's own manifest, which `default` hashes whole, as `^production` hashes those
  of the dependency closure, where module resolution reads. It is an exclusion list: a
  field added later re-lints everything.
- **The OpenAPI document** is the `METHOD /path` list `dev/nx/published-routes.mjs` prints
  with the reader `rest-route` itself uses. A failing reader prints random bytes: a miss.

Replayed over those commits, 42 of the 56 no longer change a global. By the project graph,
10 of them now move the keys of 70 of the 273 projects or fewer and 7 move 138 to 190; the other
25 also edit the SDK or `handled-error`, which 258 projects depend on.
`dev/nx/__tests__/lint-inputs.unit.test.mjs` lints one project of each kind with file reads
traced, and fails when a rule reads an excluded field of another project or a file no
input names. A rule that needs one takes it off the list or adds an input.

`nx show projects --affected` sees neither JSON nor runtime inputs, so `lint:changed` (with
or without `--types`) still counts both files whole and selects every project for either; the counts above are
cache keys. `lint:types:affected` is gone:
`pnpm lint:types` replays what did not change.

The CI `affected` job reads the same list, so a pull request that edits a manifest now runs
the application tests and package suites of that package and its dependants, not all of them
(main and the merge queue still run all). A suite that reads such a file without depending on
its package needs a `testReads` row: `@langwatch/ui` has one for the browser manifests, the
SDK and `@langwatch/mcp-server` one for the OpenAPI document. An edit to that document still
reaches 263 projects, through the `@langwatch/handled-error` row.

## Amendment, 2026-12-01: type-aware lint hashes the SDK's declarations

`lint:types` hashed every dependency's source (`^production`), and the 2026-11-30
amendment said tsgolint never reads a declaration. That holds where a project reference
leads to the package. None leads to the SDK (`langwatch` is an ignored sync dependency and
has no declaration project), so a dependant reads it through `dist`: tracing
`modules/annotation/process` gave 9 SDK `dist` declarations, no SDK source, and
handled-error from source. The target also had no `dependsOn`. CI builds the SDK before the
job, a laptop did not, so a result of an old `dist` could be cached under the new source's
key, while a key for the same declarations changed with every SDK edit.

**Keys.** `lint:types` takes `^typeReads` and `builtReads`. `typeReads` is `production`;
a package dependants read only through what its build writes (`isReadThroughDist`, today the
SDK) overrides it with its manifest. `builtReads` is `emittedReads`, as typecheck has it:
the declarations such a package's build wrote, and the generated sources of the rest of the
closure (the Prisma client). The declarations on disk are the key, so an old `dist` never
shares one with a fresh build.

**Order.** `lint:types` depends on the builds of the packages a dependant resolves to built
files (the SDK, the MCP server, mail) and on `prisma:generate`. Every `lint:types` waits for
the same tasks, so the misses are still one batch. A unit test derives the list from the
manifests.

**Native rules.** `lint:types` runs the native rules too, and their import rules read the
SDK's built JavaScript: export names and import edges. The declarations stand in for it: both
come from the same tsup entries, every name the six entries export in JavaScript is in their
declarations, and no chunk imports a workspace package. The MCP server publishes declarations
written by hand, which say nothing about its JavaScript, so its source stays in the key. Plugin
rules read nothing of the SDK (`lint-inputs.unit.test.mjs`). Plain `lint` keeps `^production`,
and `lint:tree` hashes the tree.

**Typecheck** hashed no dependency manifest: an export dropped from handled-error, or pointed
at another file, moved no dependant's key. It now hashes the `package.json` of every
dependency, without the fields no resolver reads.

Replayed over 300 commits on main (2026-11-19 to 2026-12-01, the project graph of
2026-12-01, SDK declarations emitted with tsc for the 21 commits that touched it): 12 changed
them. Projects re-linted per commit fall from 97.3 to 91.7 on average and from 39 to 32 at the
median; commits that re-lint 200 or more, from 66 to 59. What is left is `handled-error` (30),
lint globals (17) and the SDK's REST types (8 commits that nothing else made wide).

**Not covered.** A file no tsconfig includes is linted in an inferred program, which follows no
reference, so it reads a dependency's typecheck `dist` when there is one and the source when
there is not. That is every `vitest.config.ts` (through `@langwatch/vitest-config`) and about a
hundred imports in tests, scripts and end-to-end files. The key holds the source, so a laptop
with an old typecheck `dist` can still lint those files against it.

## Amendment, 2026-12-07: tests hash what they run of the SDK

`test` and `test:unit` hashed every production file of every dependency (`^production`). The
SDK is a dependency of `@langwatch/observability`, so its files were in 233 of the 246 test
keys, including files its built JavaScript never holds. A security bump in
`sdks/typescript/examples` reran almost every package suite.

Both targets now take `^runtimeReads`. It is `production`, and the SDK overrides it to leave
out three directories: `examples`, `specs` and the generated REST types
(`src/internal/generated/openapi`), which compile to no JavaScript. A unit test fails if that
last directory gains another file or a runtime value. The SDK's `production` already left out
`src/cli`. Builds, lint and typecheck keep their inputs, and the SDK's own tests still hash all
of its files.

| Edited SDK file          | Test keys moved before | After |
| ------------------------ | ---------------------- | ----- |
| an example's manifest    | 233                    | 3     |
| the generated REST types | 233                    | 2     |
| `src/observability-sdk`  | 233                    | 233   |

The SDK and the architecture enforcer, which reads `sdks/**`, still move on every SDK edit. The
server's pack tests read the example manifests, so `@langwatch/server` declares them.

`check-test-reads.ts` counted every file of a dependency as hashed, except tests and vitest
configs. It now reads the exclusions from `nx.json` and the dependency's manifest, so a test that
reads one of those files, or lists such a directory, needs a `testReads` row.
Two packages read SDK CLI sources without one and could replay a stale pass after a CLI edit:
`@langwatch/langy-browser` and `@langwatch/api-key-process` now have theirs. A full run of the
suites found one more: `@langwatch/langy-browser` also reads the compiled skills, Markdown files
that `production` leaves out.

`nx show projects --affected` follows the dependency graph, so it still selects every dependant;
they replay from the cache.

## Amendment, 2026-12-24: a single package's tests replay too

`pnpm --filter <package> test [files...]` calls Vitest directly, so it never met the Nx
cache. Calling Nx instead was measured on a 12-core machine at load 125: a replay of the
smallest package took 45 s and 15 CPU seconds, most of it building the project graph, and
every miss would have paid the same.

The patched Vitest launcher now looks for an earlier pass before it waits for a machine slot
(`dev/nx/test-results.mjs`), so a replay takes no slot and a miss still queues once. The key
holds:

- the git blob of every tracked or untracked file in the package and in every workspace
  package it reaches by any dependency field, its `testReads`, `sharedGlobals`, the root
  configuration, `patches/` and `dev/nx/`. These are whole directories, so the key holds more
  than Nx's; a unit test compares the two for every package that runs Vitest;
- the content of what git ignores in the same places (`dist`, generated sources), and the
  installed lockfile. An `.env` file counts by size and time, and is never read;
- the exact Node.js version, the directory, the arguments, and the value of every environment
  variable. A variable that only names the shell or the session counts as set or unset.

Only a run that exits 0 with Vitest's own summary saying that files passed is kept, and only
when no file in the key was written after the run started. A pass counts for a day, because a
test can read the clock, and only in the checkout that ran it: the key holds its absolute path.

**Always runs.** CI, a run started by Nx, a watcher, the projects `nx.json` does not cache, any
option outside a short list (coverage, `-u` and `--config` are not on it), and anything that can
reach a live store: a datastore variable that is set, a package with its own `.env`, or a run
that can collect a `*.integration.test.ts` file. `LANGWATCH_TEST_REUSE=0` runs the tests anyway.

Haven still chooses how many workers a run gets after this lookup, from the room it has then.
The key holds a `VITEST_MAX_WORKERS` the caller set, not the number haven chose.

**Not covered.** As with Nx, a file read outside the key that no `testReads` row names, and a
file edited by hand inside `node_modules`.

The lookup costs about 1 CPU second, and about as much again when a pass is kept: together 8 s
of wall time at load 90 on 12 cores.

## Amendment, 2026-12-30: a pull request runs the package suites it can reach

`nx show projects --affected` lists a project when any of its files or outside inputs changed,
then every dependant of it. A docs page that one test of `@langwatch/handled-error` reads listed
267 projects, and their integration suites have no cache to replay from.

On a narrowed pull request the `affected` job now runs `cmd/packagesuites -select` over that
list. A change to a file dependants run (`runtimeReads`) keeps the package and every dependant. A
change to any other file of a package keeps that package, and a `testReads` file keeps its reader.
`sharedGlobals`, the root manifest, the lockfile, `patches/` and a removed member keep Nx's whole
list. A package that exports files from `__tests__` spreads those too, although a dependant's
`test` key leaves them out.

The command also counts the shards: the fewest that end no later than eight would. If a step
fails, `package-suites` runs Nx's list over eight shards. Main and the merge queue run everything.

The rule was checked against Nx's hashes of 39 commits in a row on main: no `test` key moved in a
package it left out. Nx listed 6,625 projects over those commits, the rule 5,232, and 4,150 had a
key that moved.

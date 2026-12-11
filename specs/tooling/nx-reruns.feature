@tooling @unit
Feature: test:affected and lint:changed rerun only what an edit can change
  Nx caches test results by their inputs and lint:changed lints a change (ADR-150).
  An edit that cannot change a verdict must not cost a rerun.

  Scenario: A repo-scanning suite runs uncached, outside the cached test target
    Given a package whose tests walk the whole source tree for a forbidden pattern
    When a source file anywhere outside that package changes
    Then the package's test cache key is unchanged
    And the walking suites run every time as the uncached test:repo target

  Scenario: Tests and Markdown are not part of a package's production input
    Given a package another package depends on
    When a file under its __tests__ directory or a Markdown file in it changes
    Then the dependants' test and build cache keys are unchanged

  Scenario: A plain lint:changed lints the changed files, not their dependants
    Given one changed source file in a shared package
    When lint:changed runs without --types
    Then oxlint is given that file and no other

  Scenario: A changed lint global relints the whole tree
    Given a change to an oxlint configuration or the module catalogue
    When lint:changed runs without --types
    Then oxlint is given the whole tree
    And a module manifest or the published OpenAPI document counts whole, even where the key hashes a part

  Scenario: A lint run whose every path is ignored has no problems
    Given oxlint is given only paths its ignore patterns exclude
    When it prints "No files found to lint." and exits 1
    Then the lint run reports 0 problems and passes
    And output that is neither that line nor a JSON report still fails the run
  Scenario: A type-aware scope past half the projects lints every project
    Given a change that reaches more than half of the TypeScript projects
    When lint:types runs with --base
    Then oxlint is given every TypeScript project
    And a change that reaches half of them or fewer is given only those

  Scenario: A project's typecheck replays unless its own files or its dependencies' declarations changed
    Given every TypeScript project's typecheck target
    Then it is cached and runs after its dependencies' typecheck
    And it hashes its own files and the declarations its dependencies' tasks emitted, never their sources
    And it declares the declarations it writes as outputs, never a whole dist directory

  Scenario: A change that keeps a package's declarations replays its dependants
    Given a change to a function body in a package other packages depend on
    When pnpm typecheck runs
    Then that package's typecheck runs
    And its dependants' typecheck replays from the cache, because the declarations they hash are unchanged

  Scenario: A change to the SDK's generated CLI sources replays the SDK's dependants
    Given a change to a compiled skill or the feature map, which the SDK build writes into its generated CLI sources
    And the SDK's published declarations are unchanged
    When pnpm typecheck runs
    Then the SDK's own typecheck runs
    And every package that reaches the SDK replays from the cache, because a dependant hashes a declaration-built dependency's dist, not its generated sources

  Scenario: A typecheck hashes the configs it extends and the sources of dependencies with no declarations
    Given a project whose tsconfig extends a config outside the project
    And a dependency that publishes no declarations, so tsc reads its sources
    Then the extended config is part of the project's typecheck hash
    And so is every file its configs map in from outside the project through paths, include or files, for typecheck and lint:types alike
    And so are the production files of that dependency, and of such dependencies further down
    But a dependency's devDependencies are not

  Scenario: A change to a dependency's committed declaration file reruns its dependants' typecheck
    Given a dependency with a committed .d.ts file, which tsc reads in place because it never copies one to dist
    When that file changes
    Then the typecheck of every project that depends on it runs, rather than replaying from the cache

  Scenario: Every exported entry of a declaration-built package reaches its dependants through dist
    Given a package with a declaration build whose exports name types under dist
    Then its declaration build compiles the source of every such export, test fixtures included
    So a dependant reads the export's declarations from dist, which it hashes, and never falls back to the source

  Scenario: Generated sources and built declarations exist before a project's typecheck
    Given a project whose sources import a generated file, or whose published types its build writes
    Then its typecheck runs that generator or that build first
    And the files they write are part of its hash

  Scenario: The source typecheck and the plain lint replay from the cache
    Given the workspace project's typecheck:src and lint:tree targets
    Then both are cached
    And typecheck:src hashes the sources of every file tsc reads, never the contents of a dist directory

  Scenario: Lint runs replay through Nx except a lint of the working tree
    Given a lint run with --changed
    Then it lints the working tree's changes itself
    And a full or --base plain run resolves its scope and lints it through the cached Nx target
    And the target's run lints only the paths it was given, dropping the flags and the --base value

  Scenario: Type-aware lint batches the projects Nx did not replay
    Given a full or --base lint:types run
    Then no typecheck runs first, since tsgolint reads a referenced dependency's source and never its emitted declarations
    And every TypeScript project's lint:types is cached on its own files and what it reads of its dependencies, whatever the --base value
    And the lint runner and its executor are lint globals, so a change to either relints every project
    And the projects Nx did not replay are linted in one oxlint run, each failing only on findings in its own files
    And an oxlint process that could not run fails every project in the run, printing its output once
    And the plain lint does not wait for typecheck

  Scenario: A type-aware lint hashes the SDK's declarations, not its source
    Given the SDK, the one package its dependants read only through what its build writes to dist
    When an SDK edit leaves its declarations unchanged
    Then the SDK's own lint:types key changes and every dependant replays
    But an edit that changes a declaration, or where the SDK's exports point, changes every dependant's key
    And a declaration on disk that no build of the current source wrote never shares a key with one that did
    And a dependency read from source, as handled-error is, still changes its dependants' keys on any source edit

  Scenario: A type-aware lint runs after the builds it reads
    Given a checkout whose SDK or MCP server dist, or Prisma client, is older than its source
    When lint:types runs
    Then it builds them first, so no result of an old dist is cached under the new source's key
    And every lint:types waits for the same tasks, so the misses still form one batch

  Scenario: A typecheck hashes the manifests its imports resolve through
    Given a dependency whose package.json drops an export or points one at another file
    When pnpm typecheck runs
    Then every dependant's typecheck runs, though no declaration changed
    But a change to the dependency's version, scripts, description or dependency lists does not rerun them

  Scenario: A module's dependency edit relints that module and its dependants only
    Given a module package.json whose dependencies, devDependencies, scripts or description change
    When the lint:types keys are computed
    Then the keys of that package and of its dependants change, through their own inputs
    And every other project replays
    But a change to any other field, or an added or removed manifest, relints every project

  Scenario: No lint rule reads what its key does not hash
    Given one project of each kind, linted with the plugin rules
    Then every file the rules read is the project's, its dependencies' or a lint global
    And no rule reads the dependencies, devDependencies, scripts or description of another project's manifest

  Scenario: An OpenAPI edit relints only when it changes the published routes
    Given the published OpenAPI document, whose methods and paths rest-route reads
    When a schema or a description in it changes
    Then the lint keys are unchanged
    And an added or removed route changes every lint key
    And a document that cannot be read never gives the same key twice

  Scenario: A suite that reads a narrowed lint input declares it
    Given a manifest and an OpenAPI document no longer mark every project affected
    Then the suite that looks for every browser half reads their manifests as a test input
    And the suites that read the OpenAPI document take it as a test input

  Scenario: A nightly run checks the cache keys against an uncached run for a month
    Given the nightly workflow on the default branch
    Then it runs every typecheck and type-aware lint with no local or remote Nx cache
    And it never runs on a pull request or a branch dispatch
    And from 2026-12-28 it skips with a warning that it can be deleted

  Scenario: Build info written outside dist is a typecheck output
    Given a TypeScript config whose build info lives outside its dist directory
    Then the typecheck target declares that build info file as an output

  Scenario: A change to a committed file the SDK build reads rebuilds the SDK
    Given the SDK's committed REST client types, next to the generated files its build writes
    When the REST client types change
    Then the SDK build's cache key changes
    And it stays the same when only a file the build itself writes changes, so a build never misses its own entry

  Scenario: An SDK file its built JavaScript never holds replays the dependants' tests
    Given a package that depends on the SDK and runs the JavaScript its build wrote
    When an SDK example, an SDK spec or the generated REST types change
    Then the package's test cache key is unchanged
    But any other change to the SDK's source or manifest changes it, except one to its CLI
    And the generated REST types compile to no JavaScript

  Scenario: A test that reads a file outside its key declares it
    Given a test that reads a dependency's file or lists its directory, which nx.json or that dependency leaves out of its dependants' test keys
    When the CI check compares the recorded reads with the key
    Then it fails with the row to add, until the reading package declares the file

  Scenario: A cache replay never writes over a committed file
    Given every cached target
    Then none of its outputs is a file git tracks, so a replay leaves the checkout's own files alone
    But a generator whose committed output is computed only from files in its cache key may declare that file

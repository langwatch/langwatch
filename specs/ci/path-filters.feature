Feature: CI path filters skip unnecessary workflows on non-code changes
  As a developer
  I want CI to skip expensive workflows when only docs, specs, or config files change
  So that PR feedback is faster and CI minutes are not wasted

  Background:
    Given a workflow filtered out by "on.paths" never reports a status at all
    And a required status check that never reports blocks the pull request forever
    And so a workflow whose aggregator is required must run unconditionally instead

  # ============================================================================
  # Two ways to skip work, and which one a workflow is allowed to use
  # ============================================================================
  #
  # The "-unmodified" stub pairs this spec used to describe are gone. They were
  # replaced (#3223) by "always run, gate internally, report through an
  # alls-green aggregator", because a stub that drifts from its real workflow's
  # job names is a silently unsatisfiable required check.
  #
  # That pattern costs a runner lease to decide "nothing to do". Workflows with
  # no required check avoid the lease entirely by filtering in "on:", which
  # GitHub evaluates before allocating anything.

  Scenario: A workflow whose aggregator is required runs on every pull request
    Given the ruleset requires that workflow's "-complete" check
    When a pull request touches none of the paths it cares about
    Then the workflow still runs
    And its real jobs are skipped
    And its aggregator reports success, so the required check resolves

  @unit
  Scenario: A workflow that filters in on.paths declares no aggregator
    Given a workflow declares "on.pull_request.paths"
    When it also declares a job whose name ends in "-complete"
    Then the path-filter guard fails
    And it says the aggregator and the filter contradict each other

  @unit
  Scenario: A path filter covers every path the workflow's gate consults
    Given a workflow keeps an internal gate for per-job filters
    And it also declares "on.pull_request.paths"
    When the gate filters on a path the "on.paths" list does not cover
    Then the path-filter guard fails
    And it names the uncovered path
    And it says the job that filter guards would silently not run

  @unit
  Scenario: A negated path filter entry removes the coverage it appears to grant
    Given a workflow's "on.pull_request.paths" contains "pkg/**" and "!pkg/ssrf/**"
    When its gate filters on a path under "pkg/ssrf"
    Then the path-filter guard fails
    # GitHub applies the exclusion, so the workflow never starts for that path.
    # Checking each entry independently would let the exact R1 failure through
    # the rule written to catch it.

  @unit
  Scenario: A filter the guard cannot read is reported, never passed
    Given a workflow declares a pull-request path filter
    When the guard cannot decompose it into entries
    Then the guard fails and says which shape it could not read
    # The guard hand-parses YAML, because it runs on a bare runner with no
    # dependencies. Hand parsing has blind spots, and returning "not filtered"
    # for one would make the guard's own green meaningless — the same silent
    # pass that R1 and R2 exist to prevent, reproduced inside the guard.

  @unit
  Scenario: A push filter is not treated as a pull-request filter
    Given a workflow declares "paths" under "push" but not under "pull_request"
    Then the path-filter guard does not treat it as filtered

  # upgradelab's coverage test reads TypeScript module files, so go-ci's Go-only
  # filter skipped it on a pull request that declared a step in one.
  @unit
  Scenario: A pull request declaring a migration step runs upgradelab's coverage test
    Given go-ci's upgradelab filter lists every path that declares a step, and the path-filter guard's R1 holds "on.pull_request.paths" to it
    And the changes job outputs that filter as "upgradelab"
    When a pull request changes only a module file that declares a step
    Then the upgradelab job runs "go test ./tools/upgradelab/..."

  @unit
  Scenario: A step-declaring path missing from go-ci's upgradelab filter is reported
    When go-ci's upgradelab filter leaves out a step-declaring path
    Then the upgradelab-trigger guard names the path

  # upgradelab's evaluator cases are held to the product's own list, which is TypeScript too.
  @unit
  Scenario: The evaluator list missing from go-ci's upgradelab filter is reported
    When go-ci's upgradelab filter leaves out the file that lists the evaluators
    Then the upgradelab-trigger guard names the path

  @unit
  Scenario: A changes job that does not output the upgradelab filter is reported
    When the changes job has no "upgradelab" output read from the filter step
    Then the upgradelab-trigger guard fails, because the upgradelab job would read an empty value and never run

  @unit
  Scenario: An upgradelab job that skips while the full test job also skips is reported
    Given the full test job runs only when Go changed and the pull request is not a draft
    When the upgradelab job's if stops negating the test job's own if, or stops running the upgradelab tests
    Then the upgradelab-trigger guard fails, because a draft touching Go and a module file would run the coverage test nowhere

  @unit
  Scenario: CodeQL on a pull request runs only for workflow, auth and billing changes
    When a PR changes no file under .github/ and no auth or billing code
    Then codeql.yml does not run its analysis
    And its aggregator still reports success for the required check
    And the push to main and the nightly run analyse the whole tree

  @unit
  Scenario: A push to main runs every product check
    When a commit is pushed to the main branch
    Then every workflow pr.yml calls starts, whichever files changed
    And only the evaluator, MCP server, Go SDK and TypeScript SDK workflows diff the push and skip jobs it does not reach

  # No required check comes from a workflow filtered in on.paths, so a commit
  # that cannot change its verdict starts no run on main either.
  @unit
  Scenario: A push to main starts a path-filtered workflow only for its own paths
    Given a workflow declares "paths" under both "pull_request" and "push"
    When a pushed commit changes none of them
    Then that workflow starts no run

  # Go tests read files all over the tree: docscheck every source file, ciguard every
  # manifest. No list can say which commit leaves them alone, so main runs them all.
  @unit
  Scenario: A push to main runs every Go test and guard
    When a commit is pushed to the main branch
    Then go-ci.yaml starts and runs the Go tests, the lint and the guards, whichever files changed

  @unit
  Scenario: A file the Go tests or guards read starts them on a pull request
    When a pull request changes a Dockerfile, a chart, a package manifest, a vitest config or a fixture that a Go test reads
    Then go-ci.yaml starts and runs the job that reads it
    And the job that runs the guards does not reuse a cached result, because Go's test cache ignores files outside the module

  @unit
  Scenario: A path pull requests are checked on and main is not is reported
    When a workflow's "on.push.paths" leaves out one of its "on.pull_request.paths"
    Then the push-paths guard names the workflow and the path
    And a push with no paths, or with more of them, passes

  # ============================================================================
  # Live ingest coverage
  # ============================================================================

  @unit
  Scenario: A change to the app's HTTP ingest spine runs the SDK end-to-end job
    Given the SDK end-to-end job is the only check that posts real telemetry to a running server
    When a PR changes the app's ingest routes, their router, their OpenTelemetry body reader, or the server entrypoint
    Then the SDK end-to-end job runs even though no SDK file changed

  @unit
  Scenario: A change to the app's HTTP ingest spine does not run the paid SDK test job
    Given the SDK test job drives live model traffic through the AI Gateway
    When a PR changes app code and no SDK file
    Then the SDK test job stays skipped

  @unit
  Scenario: Every path filter the SDK workflow reads is declared by the change detector
    Given the change detector exposes only the outputs it declares
    And an undeclared output reads as an empty string rather than failing
    When the SDK workflow gates a job on a path filter
    Then that filter is declared as an output of the change detector and forced true on non-diff events

  # ============================================================================
  # Dependency scanners are path-gated, secret scanners are not
  # ============================================================================

  @unit
  Scenario: A pull request with no Go changes does not run the Go advisory scanner
    When a pull request changes no Go source and no Go module manifest
    Then dependency-scanners.yml does not run govulncheck
    And gitleaks and trufflehog still run

  @unit
  Scenario: A Go change runs the Go advisory scanner before and after merge
    When a pull request or a push to main changes Go source, a Go module manifest or dependency-scanners.yml
    Then govulncheck runs and a reachable vulnerability fails it

  @unit
  Scenario: The scheduled scan runs every dependency scanner
    When the weekly dependency-scanners cron fires
    Then govulncheck and pip-audit both run regardless of which files changed

  # CodeQL reads TypeScript, Python and workflow files, not SQL.
  @unit
  Scenario: The SQL migrations are scanned every week
    When the weekly code-scanners cron fires
    Then semgrep reads every ClickHouse migration
    And a hard-coded database name fails it

  # A scheduled run and a push to main share main's ref, so one concurrency
  # group holds them both unless the event is in its name.
  @unit
  Scenario: The weekly scans finish whatever is pushed meanwhile
    Given the weekly run of code-scanners.yml or dependency-scanners.yml is in progress
    When a commit is pushed to main
    Then the push starts in a concurrency group of its own
    And the weekly run goes on to scan the migrations or audit the Python dependencies

  @unit
  Scenario: A push that would cancel a scheduled run's own job is reported
    Given a workflow with a schedule and a push trigger that cancels the run in progress
    When its concurrency group leaves out the event name, or only tests it in a condition
    Then the scheduled-runs guard names the jobs that run differently on the two events
    And a workflow that runs the same jobs on both passes

  @unit
  Scenario: The scan script's own tests run when the script changes
    When a pull request changes neither the secrets scan script, nor its test, nor code-scanners.yml
    Then the scoping tests are skipped and gitleaks and trufflehog still scan
    And a push, a merge queue entry and the weekly run always run the scoping tests

  # ============================================================================
  # Image builds
  # ============================================================================

  @unit
  Scenario: A pull request builds the gateway and langyagent images only for what defines them
    When a pull request changes Go or TypeScript source but no Dockerfile, Go manifest or CLI generation script
    Then go-services builds no image
    And publish-docker-ecr.yml builds each image on main when one of its inputs changed

  @unit
  Scenario: A pull request that changes only the lockfile renders no chart
    When a pull request changes only pnpm-lock.yaml or package.json
    Then langwatch-chart does not start
    And the push to main renders the chart and runs both kind legs

  @unit
  Scenario: An image change without a chart change runs one kind leg
    When a pull request changes the app Dockerfile and nothing under charts/
    Then the infra leg installs that image
    And the overlays leg runs on the push to main

  # ============================================================================
  # Safety invariants
  # ============================================================================

  Scenario: No PR is permanently blocked by missing status checks
    Given every required check is a "-complete" aggregator on an always-run workflow
    When any combination of files is changed in a PR
    Then every required status check receives a result

  # ============================================================================
  # The gate never under-reports
  # ============================================================================
  #
  # GitHub's list-files API stops at 3,000 files. On #7536 (42,596 files) it
  # answered each workflow with a different subset: e2e saw app files on the
  # same head where langwatch-app-ci saw none and skipped typecheck. A skipped
  # job reports through its aggregator as a pass, so a short list is a silent
  # green rather than a red check.

  @unit
  Scenario: A pull request's changed paths are its own commits, diffed from the merge base
    Given a pull_request run of the change detector on a branch that is behind main
    When it chooses where to read the changed paths from
    Then it diffs the merge base of the base and head commits against the head commit
    And commits that reached main after the branch was cut do not count as changed
    And it does not ask the files API

  @unit
  Scenario: App CI narrows its suites and lint from the main the merge commit is built on
    Given a pull request whose event base commit is older than the main its merge commit is built on
    When app CI's affected job decides what the pull request reaches
    Then it diffs from the first parent of the merge commit, not the event's base commit
    And it runs everything when that parent cannot be read
    And the lint scope diffs from the same parent, linting everything without one

  @unit
  Scenario: Git lists every changed path in the gate's lean checkout
    Given a sparse, blobless, depth-one checkout of a pull request's merge commit
    And the pull request changes more than 3,000 files, one of them renamed
    When the base commit is fetched at depth one and diffed against the merge commit without renames
    Then every changed path is listed, the renamed file under both its names
    And no file content has to be downloaded to list them

  @unit
  Scenario: A pull_request_target run diffs the head commit by SHA with git
    Given a pull_request_target run of the change detector in a lean checkout of the base branch
    When it chooses where to read the changed paths from
    Then it fetches the base and head commits by SHA as objects only, deepening until they share a merge base
    And it diffs the merge base against the head commit with git, past 3,000 files as below them
    And nothing from the pull request is checked out, built or run
    And every untrusted value reaches the step through its environment, never inlined into the script

  @unit
  Scenario: A pull_request_target run that cannot diff by SHA runs everything
    Given a pull_request_target run of the change detector
    When the head cannot be fetched, no merge base appears within the depth cap, or a commit id is malformed
    Then every filter is forced true

  @unit
  Scenario: Git pathspecs select the same changed paths as dorny's picomatch
    Given the filters of every pull_request and pull_request_target caller of the change detector
    When every tracked path, look-alikes of the patterns and paths beneath literal patterns are matched
    Then the git pathspecs select exactly the paths dorny's picomatch selects with dot files included

  @unit
  Scenario: A change to any change-detector filter runs the pathspec parity test
    Given the parity test compares every workflow that pull requests start and that calls the change detector
    When a pull request changes one of those workflows
    Then langwatch-app-ci.yml runs the parity test, even when nothing else in it is reached

  @unit
  Scenario: A pull request filter may use neither braces nor negation
    Given a workflow triggered by pull_request or pull_request_target declares a change-detector filter
    When an entry uses braces or starts with "!"
    Then the path-filter guard fails and names the entry
    And the change detector refuses the filter at run time by forcing every filter true

  @unit
  Scenario: A push in diff mode is diffed with git and every other event runs everything
    When a push arrives at a workflow that asked for push-strategy "diff"
    Then the change detector diffs the push with git against its before-commit, or against the push base the workflow names
    And a push without that strategy, a merge queue entry, a schedule or a manual run forces every filter true

  @unit
  Scenario: A workflow that calls dorny/paths-filter directly reads pull requests with git
    Given a workflow step uses dorny/paths-filter outside the change detector
    When that step can run on a pull_request event
    Then it passes an empty token, which makes the filter diff with git
    And it diffs from the first parent of the pull request's merge commit, not the event's base commit
    And commits that reached main after the branch was cut do not count as changed

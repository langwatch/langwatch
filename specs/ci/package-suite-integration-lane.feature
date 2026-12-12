Feature: A package's integration suite runs in CI when it declares one
  As an engineer who split a package's tests into two vitest lanes
  I want CI to run both lanes
  So that the split does not quietly become a place where tests go to stop running

  # `.github/scripts/run-package-suites.ts` discovers workspace packages and runs
  # one script each: `test:unit` where a package draws the distinction, `test`
  # otherwise. Most packages are fine with that — a bare `vitest run` collects
  # `*.unit.test.ts` and `*.integration.test.ts` alike.
  #
  # A package that wants its integration files under a DIFFERENT vitest — serial
  # forks against one shared datastore instead of a concurrent pool — has to
  # exclude them from the first script and name a second. Discovery never asked
  # for the second one, so the exclusion landed and the lane did not:
  # `@langwatch/trace-process` ran `vitest run --exclude '**/*.integration.test.ts'`
  # under both of its script names, and its four integration suites ran in no job
  # at all. Nothing went red, because a suite CI never starts cannot fail.
  #
  # `@langwatch/coding-agent-process` shows the second shape of the same silence:
  # it DID declare `test:integration`, and the config behind it named one literal
  # file path that had since moved. Nothing ran that script either, so the rot
  # was invisible — and the moment discovery asks for it, vitest exits 1 with
  # "No test files found". A declared lane pointing at a moved file is a job
  # that goes red the day someone wires it, which is why the glob and the
  # wiring have to land together.
  Background:
    Given the workspace membership is discovered from pnpm rather than a hand-written list
    And the two registers gate a package rather than one of its scripts

  Rule: Both lanes run, and neither is optional

    @unit @regression
    Scenario: A package that declares an integration suite has it run
      Given a package declares a test script and a test:integration script
      When the package suites job runs
      Then both scripts are run for that package

    @unit
    Scenario: A package whose only suite is an integration suite is still discovered
      Given a package declares a test:integration script and no other test script
      When the package suites job runs
      Then its integration script is run

    @unit
    Scenario: A failing integration suite fails the package and names the script
      Given a package whose unit suite passes and whose integration suite fails
      When the package suites job runs
      Then the job fails
      And the failure names the integration script rather than the unit script

    @unit
    Scenario: An excluded package runs neither of its suites
      Given a package is registered as covered by another workflow
      And it declares both a unit and an integration script
      When the package suites job runs
      Then neither script is run


  Rule: The suites are split across runners without losing one

    @unit
    Scenario: Every package lands on exactly one shard
      Given the package suites job is split into several shards
      When every shard takes its share of the discovered packages
      Then each package is run by exactly one shard

    @unit
    Scenario: Shards are balanced by measured weight
      Given a weights file recording how many seconds each slow package takes
      When the packages are split over the shards
      Then the heaviest packages are placed first, each on the shard whose wall time it raises least

    # A shard's wall time is the sum of its heavy suites, which run alone, plus
    # its light suites divided by the concurrency, since they share the shard,
    # unless its integration or browser lane is longer: each runs one suite at a
    # time. Measured on main that model is within 1% of every shard, and
    # balancing raw seconds instead let one shard run 1073s while another ran 473s.
    @unit
    Scenario: Shards are balanced by the wall time each package adds
      Given a heavy package that runs alone and light packages that share the shard
      When the packages are split over the shards
      Then a heavy package counts for all of its seconds and a light one for its share of the concurrency
      And a shard's integration and browser lanes count at full weight, one suite at a time
      And each script adds its own recorded seconds to its own lane

    @unit
    Scenario: Every shard computes the same split
      Given the same packages and the same weights file
      When two shards each compute the split in their own process
      Then they agree on which shard runs every package

    @unit
    Scenario: A package with no recorded weight still lands on a shard
      Given a package the weights file does not name
      When the packages are split over the shards
      Then it is weighed at the default and run by exactly one shard

    @unit
    Scenario: A malformed weights file is refused
      Given a weights line that is not "<package>  <script>  <seconds>" with a positive number
      When the package suites job starts
      Then it fails instead of splitting by guesswork

    @unit
    Scenario: A weights line naming a script its package does not run is refused
      Given a weights line for a script the workspace package does not run
      When the package suites job starts
      Then it fails instead of reading a stale weight as measured

    @unit
    Scenario: A malformed shard value is refused
      Given PACKAGE_SUITES_SHARD is not "<index>/<total>"
      When the package suites job starts
      Then it fails instead of running every package on every shard

  Rule: A suite that hangs is stopped, and so is one the run abandons

    @unit
    Scenario: A suite that runs past the limit is killed and failed
      Given a suite is still running when the per-suite limit passes
      When the limit passes
      Then its whole process tree is killed
      And an ::error:: line names the suite and the limit
      And its output so far is printed and its status is 1

    @unit
    Scenario: A suite that ends inside the limit is left alone
      Given a suite ends before the per-suite limit
      When the limit would have passed
      Then nothing is killed and its own status stands

    @unit
    Scenario: A malformed suite limit is refused
      Given PACKAGE_SUITES_TIMEOUT_SECONDS is set to something that is not a positive integer
      When the limit is read
      Then the run refuses it rather than guessing, and an unset value gives the default

    @unit
    Scenario: Unset or empty limits give the defaults
      Given PACKAGE_SUITES_TIMEOUT_SECONDS or PACKAGE_SUITES_LEG_DEADLINE_SECONDS is unset or empty
      When the limits are read
      Then the suite limit is 1800 seconds and there is no leg deadline

    @unit
    Scenario: A set leg deadline applies
      Given PACKAGE_SUITES_LEG_DEADLINE_SECONDS is set to a positive integer
      When the limit is read
      Then that many seconds is the leg deadline

    @unit
    Scenario: A malformed leg deadline is refused
      Given PACKAGE_SUITES_LEG_DEADLINE_SECONDS is set to something that is not a positive integer
      When the limit is read
      Then the run refuses it rather than guessing

    @unit
    Scenario: CI sets the leg deadline from the job's timeout
      Given the package-suites job times out at 45 minutes and the nightly flaky hunt at 60
      When the workflows are read
      Then the first sets PACKAGE_SUITES_LEG_DEADLINE_SECONDS to 2280 and the second to 3180

    @unit
    Scenario: A late suite is killed at the leg deadline and named
      Given the leg deadline is nearer than a late suite's own limit
      When the deadline passes while that suite is running
      Then its process tree is killed
      And an ::error:: line names the suite and says the leg deadline fired

    @unit
    Scenario: A suite that would start past the leg deadline is failed without starting
      Given the leg deadline has already passed
      When the next suite is due to start
      Then it is not started and fails at once with the same named ::error:: line

    @unit
    Scenario: Killing the tracked suites stops only those still running
      Given two suites are tracked and one has already ended
      When the run kills what it tracks
      Then the suite still running is killed and the ended one is not

  Rule: A pull request runs the suites its change reaches

    @unit
    Scenario: A pull request runs only the suites its change reaches
      Given the affected job lists the projects a pull request reaches
      When the package suites job runs
      Then only the packages in that list are sharded and run

    @unit
    Scenario: A pull request balances over only the packages it reaches
      Given the affected job lists a few projects
      When those packages are split over the shards
      Then the weights of the unaffected packages play no part in the split

    @unit
    Scenario: Without an affected list every suite runs
      Given a push to main, a merge group, a global input change or a failed affected step
      When the package suites job runs
      Then every discovered package is sharded and run

  Rule: A shard runs several suites at once without letting them collide

    # The patched vitest launcher gives each suite two workers, so a shard that ran
    # them one after another left half of a runner's four cores idle. A heavy suite
    # runs alone: design-system's story tests time out under any CPU sharing.
    # Integration suites
    # stay one at a time because their files share one datastore and run serially
    # for that reason. Browser suites stay one at a time because they share
    # one Playwright browser cache. Each suite's output is held back and printed as
    # one group when it ends, so two never interleave.
    # An integration suite and a browser suite never overlap either (tasks#1178).

    @unit
    Scenario: A shard runs several suites at once
      Given a shard with more suites than its concurrency
      When the package suites job runs
      Then up to that many suites run at the same time

    @unit
    Scenario: Only one integration suite runs at a time
      Given two packages that each declare an integration suite
      When the package suites job runs them concurrently
      Then their integration suites never overlap

    @unit
    Scenario: Only one browser suite runs at a time
      Given two packages that each declare a browser suite
      When the package suites job runs them concurrently
      Then their browser suites never overlap

    @unit
    Scenario: An integration suite and a browser suite never run at the same time
      Given one package that declares an integration suite and another that declares a browser suite
      When the package suites job runs them concurrently
      Then the integration suite and the browser suite never overlap
      And the unit suites still run alongside them

    @unit
    Scenario: A heavy suite runs alone
      Given a shard with packages whose recorded weight marks them as heavy
      When the package suites job runs concurrently
      Then no other suite runs while a heavy suite runs
      And every heavy suite starts before any light one

    # Alone with the launcher's two workers, a heavy suite left half of a
    # four-core runner idle, and heavy suites are about half of a shard's work.
    @unit
    Scenario: A heavy unit suite running alone uses every core
      Given a heavy package's unit suite on a runner with four cores
      When the package suites job starts it
      Then it runs with four workers

    @unit
    Scenario: A heavy suite that needs a quiet CPU keeps the launcher's workers
      Given design-system's suite, or a heavy package's integration or browser suite
      When the package suites job starts it
      Then it keeps the worker count its config and the launcher give it

    # A heavy suite has its shard to itself, so one whose files are isolated by
    # construction can use the cores the rule leaves idle. @langwatch/analytics-process's
    # integration lane spent 270 to 400s standing up a container and a database per
    # file, two files at a time.
    @unit
    Scenario: A heavy integration suite whose files are isolated runs more of them at once in CI
      Given an integration suite whose files cannot see one another's state
      When its config asks for three workers and it runs in CI
      Then its files run three at a time, with concurrency asked for by name
      And off CI the launcher's own worker count stands
      And a worker count exported on purpose, other than the launcher's default, stands

    @unit
    Scenario: A shard starts its heaviest suites first
      Given a shard whose packages differ in recorded weight
      When the package suites job runs
      Then it starts them heaviest first, so a long suite does not run alone at the end

    @unit
    Scenario: A package's own suites run one after another, in order
      Given a package with a unit suite and an integration suite
      When the package suites job runs concurrently
      Then its integration suite starts only after its unit suite finished
      And a later suite of the package never overtakes one waiting for its slot

    @unit
    Scenario: A suite's output is printed as one group when it ends
      Given two suites that print while both are running
      When each of them ends
      Then each suite's output is printed as one group, never interleaved

    @unit
    Scenario: A cancelled run prints what its unfinished suites said
      Given a suite that is still running when the run is cancelled
      When the runner flushes on cancellation
      Then what that suite printed so far appears once, as an unfinished group

    @unit
    Scenario: Without a concurrency setting the suites run one at a time
      Given PACKAGE_SUITES_CONCURRENCY is not set
      When the package suites job runs
      Then each suite runs alone, as before

    @unit
    Scenario: A malformed concurrency value is refused
      Given PACKAGE_SUITES_CONCURRENCY is not a positive whole number
      When the package suites job starts
      Then it fails instead of guessing how many suites to run at once

  Rule: An unchanged suite replays its pass instead of running again

    @unit
    Scenario: A suite Nx caches runs through Nx
      Given a package whose suite script is one nx.json caches
      When the package suites job runs it
      Then it runs through Nx, so an unchanged suite replays its recorded pass

    @unit
    Scenario: An integration or browser suite runs uncached
      Given a package's integration or browser script
      When the package suites job runs it
      Then it runs through pnpm, every time

  # Bound by tools/ciguard/mainsuites_test.go (the workflow's shape) and
  # tools/slacknotify/slacknotify_test.go (the post). One unsplit job runs every
  # integration suite one after another, about three times a shard's wall time.
  Rule: Main splits the suites like a pull request and tells Slack when they fail

    @unit
    Scenario: A push to main splits the package suites over eight jobs
      Given a merge to main
      When langwatch-app-ci runs for that commit
      Then package-suites runs as eight jobs holding every suite but the browser suites, the same split a pull request gets
      And the browser suites run as one job beside them
      And a newer merge waits for that run instead of cancelling it

    @unit
    Scenario: A red package-suites run on main posts to Slack
      Given a package-suites shard fails or times out on main and no shard was red in the previous finished run
      When the run reaches its Slack job
      Then Slack gets the job, the commit and a link to the run

    @unit
    Scenario: A red main posts once per red package-suites leg
      Given one or more numbered legs, the browser leg or both fail or time out on main
      When the run reaches its Slack job
      Then Slack gets one post per red leg, named as that leg
      And a failed lookup of the run's jobs still posts, as the whole package-suites job

    @unit
    Scenario: A repeat failure or timeout on main posts once
      Given a package-suites shard failed or was cancelled in the previous finished run on main
      When any shard is red again
      Then Slack gets nothing new

  # Bound by packages/clickhouse-client/src/__tests__/clickhouse-test-templates.integration.test.ts.
  # Replaying the shipped migrations takes about sixteen seconds and holds the
  # machine-wide schema lock, so files that each replay them queue behind one another.
  Rule: A suite that needs the shipped ClickHouse schema builds it once per server

    @integration
    Scenario: A migrated schema is built once and copied into each file's database
      Given two test files that each need the same template database on one server
      When both provision their own database at the same time
      Then the template is built once
      And each file's database gets every table, view and row the template holds

    @integration
    Scenario: A copied materialised view writes into its own database
      Given a copy whose materialised view reads one of the copy's tables
      When that table receives rows
      Then the copy's own target gets them and the template and the other copies stay empty

    @unit
    Scenario: A copied statement keeps its string literals
      Given a template view whose query holds the template's name in a string literal
      When it is copied into a file's database
      Then its qualifiers name the copy and the literal reads as before

    @unit
    Scenario: The template is named by the migrations it holds
      Given the shipped migration files
      When one file's content changes
      Then the digest naming the template changes

    @unit
    Scenario: The template is named by the code that shapes it too
      Given the migration runner, TTL reconciler and migrate task sources
      When one of them changes
      Then the digest naming the template changes

    @integration
    Scenario: Building a template drops its older versions
      Given a template built from older migrations is still on the server
      When a template built from the current migrations is built
      Then the older template is dropped
      And databases that are not a version of that template stay

  Rule: The api's suites that read only the test Postgres run where it is migrated

    # @langwatch/platform-api is in the excluded register because test-unit runs its suite, and
    # test-unit starts no datastore. Its suites that open the test Postgres themselves run in the
    # package suites job instead (cmd/apipostgressuites). The live api suites, which also need
    # Redis and ClickHouse beside a booted api, are picked only when named in LiveAdmitted
    # (tools/apipostgres), once seen passing in that job, which stands up all three stores.

    @unit
    Scenario: An api suite that reads the test database itself is run by the package suites job
      Given an api integration suite that reads LANGWATCH_TEST_DATABASE_URL itself
      When the api's Postgres suites are picked
      Then it is picked

    @unit
    Scenario: An api suite that boots the live stores is left to its own lane
      Given an api integration suite that reaches the stores only through the live fixture
      When the api's Postgres suites are picked
      Then it is not picked

    @unit
    Scenario: A live api suite admitted by name is run by the package suites job
      Given a live api suite named in the admitted list, beside one that is not
      When the api's Postgres suites are picked
      Then only the admitted one is picked, and a skipped run of it fails the job

    @unit
    Scenario: An api Postgres suite that passes no test fails the job
      Given a picked api suite that skipped every test, or was not run at all
      When its run is judged
      Then the job fails naming that suite

    @unit
    Scenario: The package suites job runs the api's Postgres suites on one shard after the upgrade
      Given the package suites job in langwatch-app-ci.yml
      Then one shard runs the api's Postgres suites
      And it runs them after the upgrade has migrated the test database

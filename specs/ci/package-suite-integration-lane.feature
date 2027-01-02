Feature: A package's integration suite runs in CI when it declares one
  As an engineer who split a package's tests into two vitest lanes
  I want CI to run both lanes
  So that the split does not quietly become a place where tests go to stop running

  # `cmd/packagesuites` discovers workspace packages and runs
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
    And the excluded register names a package and which of its scripts another workflow runs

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
      Given a weights line that is not "<package>  <seconds>" with a positive number
      When the package suites job starts
      Then it fails instead of splitting by guesswork

    @unit
    Scenario: A malformed shard value is refused
      Given PACKAGE_SUITES_SHARD is not "<index>/<total>"
      When the package suites job starts
      Then it fails instead of running every package on every shard

  # One package script can outlast every other shard on its own: analytics-process's
  # integration lane ran 639s of shard 1's 13 minutes while the others ran 4 to 9.
  # `.github/package-suites.split` names such a script and a part count; each part runs
  # the script with vitest's `--shard=<index>/<parts>`, which splits its files by a hash
  # of their path, so the parts together run every file exactly once.
  Rule: A slow script runs as parts on different shards

    @unit
    Scenario: A split register line names a package, a script and its part count
      Given a split register line "<package>  <script>  <parts>" with an optional note
      When the package suites job starts
      Then it splits that script of that package into that many parts

    @unit
    Scenario: A malformed split register is refused
      Given a split line without a part count, with fewer than two parts, or naming a script twice
      When the package suites job starts
      Then it fails instead of running the script whole

    @unit
    Scenario: A split naming a script no package runs is refused
      Given a split naming a package the workspace does not have, a script the gate does not run, or a script that does not end in vitest run
      When the package suites job starts
      Then it fails, naming the line

    @unit
    Scenario: A split script runs as parts the balancer places apart
      Given a package whose integration script is split into three parts
      When the units are split over the shards
      Then the package's other scripts stay one unit and each part is a unit of its own
      And every unit is run by exactly one shard, heavy parts on different shards

    @unit
    Scenario: A part weighs its share of the script
      Given a weights file with the package's seconds and a line for the split script
      When the units are weighed
      Then each part weighs the script's seconds divided by the part count
      And the package's other scripts weigh what is left of the package
      And a split script without its own line weighs its package's even share

    # Vitest divides the files by count, not by time: part 3/3 of analytics-process ran 413
    # to 670s while the other two ran 145 to 337s, on the slice that was already the longest.
    @unit
    Scenario: A part with a measured line of its own weighs that
      Given a weights file with a line for one part of a split script
      When the units are weighed
      Then that part weighs its own seconds
      And a part without a line, or measured under another part count, weighs its share

    @unit
    Scenario: A part runs its script with vitest's shard argument, uncached
      Given one part of a split script
      When the package suites job runs it
      Then it runs through pnpm with "--shard=<index>/<parts>" appended, even for a script Nx caches

    @unit
    Scenario: A part's log group and report name its shard
      Given one part of a split script
      When it ends, in the package suites job or the nightly flaky-test hunt
      Then its log group names the script with its shard argument
      And its nightly report has a name of its own that reads back as the command to rerun

    # Shard 1 also runs the repo-scanning suites and the LWQL manifest check, about 30s, after
    # its package suites.
    @unit
    Scenario: Shard 1 gets fewer suites for the steps it runs after them
      Given PACKAGE_SUITES_FIRST_SHARD_SECONDS names what shard 1 runs after its suites
      When the units are split over the shards
      Then shard 1 starts the balance with those seconds already counted
      And a malformed value is refused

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

    # One Nx call per suite. Without the daemon each call starts a process per plugin
    # and reads the whole project graph again before its suite can start.
    @unit
    Scenario: The suites of a shard share one Nx daemon
      Given the package suites job, where CI turns the Nx daemon off by default
      When its environment is read
      Then it turns the daemon on for the suites
      And it drops the daemon state another runner's results brought along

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
      Then package-suites runs as eight jobs, the same split a pull request gets
      And a newer merge waits for that run instead of cancelling it

    @unit
    Scenario: A red package-suites run on main posts to Slack
      Given a package-suites shard fails or times out on main and no shard was red in the previous finished run
      When the run reaches its Slack job
      Then Slack gets the job, the commit and a link to the run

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

    # The suites of an organization move open two databases for each test, and a move runs
    # statements for every table of a database, so what a suite never writes to costs it time.
    @integration
    Scenario: A suite copies only the tables it names
      Given a suite that names the tables of the template that it uses
      When its database is copied
      Then it holds those tables and the views that name no other table
      And a name the template has no table for is refused

    # Stopping merges on a table cancels the mutations that run on it. Files of one lane share the
    # migrated database and can run at the same time, so another file's mutation would then fail.
    @integration
    Scenario: A suite that stops merges works on empty copies of its tables
      Given a migrated database that holds rows and that other test files use
      When a suite takes copies of the tables it names and stops merges on them
      Then the copies hold no rows and the suite keeps every part it writes
      And a mutation on the shared table finishes while merges are stopped on the copy

    @unit
    Scenario: A module test that stops merges on a shared table fails the job
      Given a module's integration test file, or a fixture beside it, that stops or starts merges
      And that names no table, or makes no database of its own and names none before the table
      When the package suites job starts
      Then it fails, naming the file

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

    @integration
    Scenario: A suite's migrated database is copied once and reused after
      Given a suite whose database was copied from the migrated template
      When the suite asks for its migrated database again
      Then it gets the same database with the rows it wrote, without a new copy

    @integration
    Scenario: A test row with a fixed date outlives its table's retention
      Given a migrated test database with a row far past its retention and a gateway spend row of 2020
      When both tables merge
      Then both rows are still there
      And a test that starts retention merges on its table sees the row deleted

  Rule: Every integration test file runs in some CI job, and proves something there

    # The three applications were excluded from this job as a whole because test-unit runs
    # them. test-unit runs `test`, whose config leaves integration files to a lane nothing ran,
    # so the worker's thirteen ran in no job, and starts no datastore, so most of the api's live
    # suites skipped every test and reported a pass. The register now names scripts.

    @unit
    Scenario: A package excluded for one script still runs its other one
      Given a register line naming only the unit script of a package with an integration script
      When the package suites job runs
      Then the integration script is run
      And a line naming every script of a package leaves it out whole

    @unit
    Scenario: The three applications' integration suites run in the package suites job
      Given the api and the worker each declare an integration script
      When the excluded register is read
      Then it names only their unit scripts, which test-unit runs

    @unit
    Scenario: An integration test file no CI script collects fails the job
      Given a file named *.integration.test.ts that every script CI runs in its package leaves out
      When the package suites job starts
      Then it fails, naming the file
      And a config that picks files by a variable, or is made by a builder the check does not know, counts as collecting none
      And a test:browser script counts for what its browser config picks, by default only *.browser.test files

    @unit
    Scenario: A registered script its workflow does not run fails the job
      Given a register line whose reason names a workflow with no step for one of its scripts
      When the package suites job starts
      Then it fails, naming the workflow and the script
      And a step that runs the script of another package only does not count
      And a step that names a file or folder to run does not count
      And a path that is an option's value, such as a config or an output file, narrows nothing
      And a step that takes its package from a row of the job's matrix counts

    @unit
    Scenario: An integration script no single report covers fails the job
      Given a test:integration script that chains two vitest runs, or does not end in one
      When the package suites job starts
      Then it fails, asking for a test:integration:<name> script per run
      And a test:integration:<name> script runs in the integration lane like the first

    @unit
    Scenario: The package suites job asks every integration file for a passed test after the upgrade
      Given the package suites job in langwatch-app-ci.yml
      Then it runs the suites after the upgrade has migrated the test databases
      And it requires a passed test of every integration file

    @unit
    Scenario: An integration file that skips every test fails the job
      Given an integration suite that exits 0 with a file whose tests were all skipped
      When its report is judged
      Then the job fails naming that file
      And so does an integration file a unit script collects, read from its output

    @unit
    Scenario: An integration file registered as silent may skip every test
      Given a file named in .github/package-suites.silent with the reason it skips in CI
      When its suite skips every test of it
      Then the job passes
      And a line without a reason, or naming a file that is gone, is refused

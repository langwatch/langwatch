@tooling @unit
Feature: A package's tests are not run again while nothing they read has changed
  `pnpm --filter <package> test [files...]` calls Vitest directly, past the Nx cache.
  The patched launcher looks for an earlier pass before it waits for a machine slot,
  and reuses it only when every input of the run is the same (ADR-150).

  Rule: a pass counts only for the same run

    Scenario: The same command after a pass is not run again
      Given a package's tests passed in this checkout
      When the same command runs again with nothing changed
      Then it exits 0 without waiting for a slot or running a test
      And it says when the tests passed, how many there were and how to run them anyway

    Scenario: A change to anything the tests read runs them
      Given a package's tests passed
      When one of these changes, committed or not: a file of the package or of a workspace package it reaches, a file its tests read elsewhere, a root configuration file, the installed packages, or a built or generated file git ignores
      Then the tests run
      And an edit to a package it does not reach leaves the earlier pass in place
      And so does a commit of the files as they were tested

    Scenario: Another way of running the tests is another run
      Given a package's tests passed
      When the Node.js version, the arguments, the named files, the directory or an environment variable differs
      Then the tests run
      And a variable that only names the shell or the session counts as set or unset

    Scenario: The key holds every input Nx hashes for the same tests
      Given every workspace package whose tests Vitest runs
      Then each file its Nx `test` target takes as an input is one the key holds
      And so are its dependencies as Nx sees them

    Scenario: A pass is reused for a day at most
      Given a package's tests passed more than 24 hours ago
      When the same command runs again
      Then the tests run

  Rule: only a full pass of an unchanged tree is kept

    Scenario: A failure is never kept
      Given a run that failed, was interrupted, or found no test file that passed
      When the same command runs again
      Then the tests run

    Scenario: A file written while the tests ran keeps nothing
      Given a run that passes
      When a file it reads was written after the run started, even if the edit was undone
      Then the pass is not kept, and the run says so

  Rule: some runs always run

    Scenario: Tests against a live database always run
      Given a test database variable is set, or the package has its own .env file, or the run can collect a `*.integration.test.ts` file
      When the tests run
      Then no earlier pass is looked for and none is kept

    Scenario: CI, Nx and special runs always run
      Given a run in CI or started by Nx, a watcher, a package nx.json does not cache, LANGWATCH_TEST_REUSE=0, or an option such as coverage, a snapshot update or another config
      When the tests run
      Then no earlier pass is looked for and none is kept

    Scenario: A lookup that fails runs the tests
      Given git or the workspace cannot be read
      When the tests run
      Then they run as if there were no earlier pass, and the reason is printed

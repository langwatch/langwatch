Feature: A pull request runs the package suites its change can reach, on the shards they need
  As an engineer waiting on a pull request
  I want CI to leave out suites my change cannot affect
  So that a docs page does not start every integration suite on eight runners

  # `nx show projects --affected` marks a project touched when a file matches an outside input of
  # any of its targets, lint included, or any file of its folder, tests included. It then marks
  # every dependant. A public docs page is read by one test of @langwatch/handled-error, so
  # editing it listed 232 of the 233 packages. Unit suites could replay their pass; integration
  # suites always run. `cmd/packagesuites -select` keeps the listed packages the change can
  # reach. Nx's own hashes of 39 commits in a row on main agree: no package it left out had a
  # `test` key that the commit moved. Main and the merge queue still run every suite.

  Rule: A package runs when the change can reach what its suites run or read

    @unit
    Scenario: A source file reaches its package and every dependant
      Given a change to a file a package's dependants run
      When the reach is computed
      Then the package and everything that depends on it, directly or not, are reached

    @unit
    Scenario: A test file reaches its own package only
      Given a change to a package's test file
      When the reach is computed
      Then that package is reached and its dependants are not

    @unit
    Scenario: A file another package's tests read reaches that package only
      Given a change to a docs page that a test of one package reads
      When the reach is computed
      Then that package is reached and its dependants are not

    # The live suites of the api and the worker upgrade the test database by starting apps/tasks.
    @unit
    Scenario: A change to the upgrade program reaches every suite that starts it
      Given the packages whose tests start the program in apps/tasks
      When a file of that program changes
      Then each of them is reached, the api and the worker among them

    @unit
    Scenario: A change to an API reference page reaches the api's suites
      Given the api's integration suite reads the API reference pages and docs/docs.json
      When one of them changes
      Then the api is reached

    @unit
    Scenario: A change to another application's start script reaches the api's suites
      Given the api's suites hold that the worker and the browser application never migrate
      When the manifest of either changes
      Then the api is reached

    @unit
    Scenario: Exported test support reaches the dependants that import it
      Given a package whose manifest exports a file under __tests__
      When a support file under its __tests__ changes
      Then its dependants are reached
      And a change to one of its test files still reaches the package only

    @unit
    Scenario: Test support behind a testing entry reaches the dependants that import it
      Given a package whose manifest exports src/testing.ts, which re-exports a file under __tests__
      When a support file under its __tests__ changes
      Then its dependants are reached

    # The path is looked for in quotes, as an import, a file read or a glob, so a file counts as
    # imported whenever that is in doubt.
    @unit
    Scenario: Test support no dependant can import reaches its own package only
      Given a package that exports some of its test support
      When a support file that neither its exports nor its source lead to changes
      Then that package is reached and its dependants are not

    @unit
    Scenario: Test support the source of a package names reaches its dependants
      Given a package whose source names a file or a folder of its test support
      When a file there changes
      Then its dependants are reached
      And a file only its Vitest configuration names reaches the package only

    # The api scans the source of every module and package, and both of its scans skip tests.
    @unit
    Scenario: A package that scans source but skips test files is not reached by one
      Given a package whose tests scan the source of others and leave their test files out
      When a test file changes
      Then that package is not reached, unless its row names the file itself

    @unit
    Scenario: An input of a target that writes code reaches the dependants
      Given a package whose build reads a file outside its folder
      When that file changes
      Then the package and its dependants are reached
      And a file only its lint or typecheck reads reaches nothing

    @unit
    Scenario: A change only Nx can place keeps Nx's whole list
      Given a change to the lockfile, the root manifest, a shared input or the manifest of a removed package
      When the packages are selected
      Then every package Nx listed stays

    @unit
    Scenario: The selection never adds a package Nx did not list
      Given a change that reaches a package missing from Nx's list
      When the packages are selected
      Then that package is not added

    @unit
    Scenario: The application suites run for what the change reaches
      Given a selection that holds some of the applications
      When the application jobs are listed
      Then only those applications are listed, or the api alone when there are none

  Rule: A pull request uses as many shards as its suites need

    # Each shard spends about three minutes on its setup before its first suite.
    @unit
    Scenario: A few light packages run on one shard
      Given a selection whose suites take a few minutes in all
      When the shards are chosen
      Then one shard is listed

    @unit
    Scenario: Fewer shards never end later than the full count would
      Given a selection with one suite longer than all the others together
      When the shards are chosen
      Then the fewest shards are listed whose longest is no longer than the longest of eight, or than seven minutes

    @unit
    Scenario: The package suites job reads the selection and falls back to everything
      Given langwatch-app-ci.yml
      When the selection step fails, is skipped, or the change was not narrowed
      Then package-suites runs over eight shards with Nx's own list
      And the selection step runs only for a narrowed pull request

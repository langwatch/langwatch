Feature: One workflow starts a pull request's product checks
  Every product check used to start on every pull request and spend two
  runners deciding there was nothing to do. pr.yml decides once which checks a
  change reaches and calls only those. Plan: dev/docs/plans/ci-redesign.md

  @unit
  Scenario: Each product check starts only when a change reaches its own paths
    Given a product check whose detect-changes step consults some paths
    When .github/pr-filters.yml is generated from the product checks
    Then that check's key holds every one of those paths
    And a change to pr.yml or its filter starts every check

  @unit
  Scenario: pr.yml is the only way a pull request starts a product check
    Given the product checks pr.yml calls
    When their triggers are read
    Then each can be called and none starts on its own for a pull request or the merge queue
    And pr.yml calls each only when its key changed

  @unit
  Scenario: A workflow a product check calls keeps the same promises
    Given a product check that calls another workflow
    When the two are read
    Then the other workflow can be called and does not start on its own for a pull request or the merge queue
    And every path it consults is in the product check's own filters

  # docs-site.yml builds the site and checks its links. Main starts it alone,
  # because only that workflow may deploy.
  @unit
  Scenario: A broken docs link blocks the merge
    Given a pull request or a merge queue run that changes a path the docs site checks
    When docs-ci.yml calls docs-site.yml
    Then docs-complete, which ci-complete waits for, fails when the build or the link check fails
    And the site is built by that call alone, once per mount
    And a push to main is checked by docs-site.yml's own run

  @unit
  Scenario: Called checks never cancel each other
    Given the product checks pr.yml calls
    When their concurrency groups are read
    Then none is named after the calling workflow

  @unit
  Scenario: A cancelled run does not wait for its called checks to report
    Given a run cancelled because a newer push replaced it
    When its called checks reach their complete jobs
    Then those jobs do not queue for a runner
    And only ci-complete still reports the cancelled run

  @unit
  Scenario: A pull request with wrong types stops its long suites
    Given a pull request whose suites and e2e run beside the type checks
    When the typecheck or the type-aware lint fails
    Then that job stops the run after it posted its own result
    And ci-complete still reports the run as failed
    And no suite waited for the type checks to start

  @unit
  Scenario: A failed type check never stops a run outside a pull request
    Given a run on main or in the merge queue, or a pull request labelled ci:full
    When the typecheck or the type-aware lint fails
    Then the rest of the run continues

  @unit
  Scenario: The checks main requires keep reporting
    Given the checks main's ruleset and branch protection require
    When ci-complete runs
    Then it posts each of them from the call that used to report it
    And a skipped call counts as passed

  @unit
  Scenario: The merge queue runs every product check
    Given a merge queue run
    When pr.yml decides what to start
    Then it starts every product check

  @unit
  Scenario: A failed change check fails every check main requires
    Given the job that decides which checks to start failed
    When ci-complete runs
    Then it posts each check main requires as failed, not as skipped and passed

  @unit
  Scenario: A required check of the app posts as soon as its own job ends
    Given the app call's typecheck and build jobs, which decide the required typecheck and build checks
    When one of those jobs ends, before the rest of the app call
    Then it posts its check from its own result
    And ci-complete posts the same result again, or the call's result when the job did not run

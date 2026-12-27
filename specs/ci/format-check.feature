Feature: Every pull request checks the whole repository's formatting
  The format check reads every file, so a path filter on it lets an unformatted
  file into main and every later pull request then fails on that file.

  @unit
  Scenario: The format check runs on every pull request and merge queue run
    Given a change that reaches no product check's paths
    When pr.yml decides what to start
    Then it calls the format check without waiting for the change filter
    And no condition can skip the call or its job

  @unit
  Scenario: An unformatted file blocks the merge
    Given the format check failed or was skipped
    When ci-complete runs
    Then ci-complete fails

  @unit
  Scenario: Every push to main checks formatting
    Given a push to main that touches any path
    When its workflows start
    Then the format check runs with no path filter

Feature: Wait for required checks
  As a repository maintainer
  I want a step that waits until every check the base branch requires has
  finished on the head commit
  So that whatever runs after it starts only on a change CI passed

  # tools/waitforchecks reads the checks the branch requires, merges runs of the
  # same check to the newest one and fails when a required check failed.

  @unit
  Scenario: The review waits for every required check on the head commit
    Given CI passed and a check the base branch requires is still running on the head commit
    When the review job starts
    Then its wait step keeps polling the check runs
    And no review is posted until that check has finished

  @unit
  Scenario: A check the branch does not require never holds the review
    Given CI passed and every required check passed
    And an optional workflow's check is still running and another optional one failed
    When the wait step reads the check runs
    Then the wait ends at once and the bot step runs

  @unit
  Scenario: A required check that has not reported yet keeps the review waiting
    Given the base branch requires a check that has no check run or status on the head commit yet
    When the wait step reads the check runs
    Then it counts that check as pending, named "<name> (not reported yet)"

  @unit
  Scenario: A required check posted as a commit status counts
    Given the base branch requires a check that ci-complete posts as a commit status
    When the wait step reads the head commit's statuses
    Then a success status satisfies it and a failure or error status fails the wait

  @unit
  Scenario: With no required checks to read, the review waits for every check
    Given the base branch's rules require no status checks
    When the wait step reads the check runs
    Then it waits for every other check on the head commit, as before rules existed

  @unit
  Scenario: A failed required check fails the review job
    Given CI passed and a required check on the head commit failed
    When the wait step reads the check runs
    Then the wait step names the failed check in "another check failed: <names>; fix it and push"
    And the wait step exits non-zero
    And the review job ends red, never green-skipped

  @unit
  Scenario: A check that ran twice counts only its newest run
    Given a workflow's check on the head commit was cancelled by a newer run of the same workflow
    And the newer run passed
    When the wait step reads the check runs
    Then only the newest run of that check counts
    And the review is not blocked by the cancelled run

  @unit
  Scenario: A cancelled check that a newer run of its workflow renamed does not block the review
    Given a workflow run on the head commit was cancelled before its matrix job expanded, leaving a check named "app / test-unit"
    And a newer run of the same workflow passed with the expanded checks "app / test-unit (worker)" and "app / test-unit (ui)"
    When the wait step reads the check runs
    Then the cancelled "app / test-unit" check does not count
    And the review is not blocked by it

  @unit
  Scenario: A failed check from an older run of the workflow still blocks the review
    Given a check failed in an older run of a workflow
    And a newer run of the same workflow does not run a check of that name
    When the wait step reads the check runs
    Then the wait step names that check as failed

  @unit
  Scenario: Same-named checks from different workflows are counted separately
    Given two workflows each have a check named "test" on the head commit
    And one passed and the other failed
    When the wait step reads the check runs
    Then the wait step names "test (failure)" as a failed check

  @unit
  Scenario: A check whose workflow run is unknown is never merged with another
    Given a check run whose check suite is not in the head commit's workflow runs
    When the wait step reads the check runs
    Then that check run is keyed on its own check suite
    And it is never merged with a same-named check from another suite

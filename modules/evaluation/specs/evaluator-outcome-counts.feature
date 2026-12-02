Feature: Evaluation counts online evaluator outcomes for a staff investigation
  A staff ops function asks evaluation how a set of projects' online evaluators ran over a time
  range: runs, errors, skipped runs and errors by code, per evaluator. The answer carries ids,
  counts, codes and times only. A stored error is free text that may hold trace text or a
  provider echo, so evaluation reduces it to a code from a closed set inside the store and the
  message never leaves it (ADR-202, amendment 2026-11-25).

  @integration
  Scenario: Runs of each evaluator are counted with their errors by code
    Given a project whose evaluator ran three times in the range
    And one run settled as a timeout error and one was skipped
    When evaluation counts the project's evaluator outcomes over the range
    Then the evaluator shows 3 runs, 1 error, 1 skipped and 1 "timeout" error
    And the time of the last error

  @integration
  Scenario: Only the latest revision of a run is counted
    Given a run that first errored and was then processed on a retry
    When evaluation counts the project's evaluator outcomes
    Then the run counts once and not as an error

  @integration
  Scenario: Another project's runs are never counted
    Given two projects with evaluator runs in the range
    When evaluation counts outcomes for one of them
    Then only that project's evaluators appear

  @integration
  Scenario: Runs outside the range are not counted
    Given a run scheduled before the range starts
    When evaluation counts the project's evaluator outcomes over the range
    Then the run is not counted

  @integration
  Scenario: Projects read in one set count the same as read one by one
    Given two projects of one organization with evaluator runs in the range
    When evaluation counts both projects' outcomes together
    Then the counts are the same, in the same order, as counting each project alone

  @integration
  Scenario: Each project in a set keeps its own row cap
    Given two projects of one organization with evaluator runs in the range
    When both are read in one statement with a cap of one row per project
    Then each project gets its own first row by evaluator and error code

  @unit
  Scenario: An organization with more than 50 projects gets its counts
    Given an organization with 51 projects, or with 3,000
    When evaluation counts their evaluator outcomes
    Then every project's counts come back, in the order the projects were given

  @unit
  Scenario: Projects are read 50 at a time, one statement after another
    Given an organization with 120 projects
    When evaluation counts their evaluator outcomes
    Then it reads them in 3 statements over sets of at most 50 projects
    And each project keeps its cap of 2,000 rows
    And no two statements run at once

  @unit
  Scenario: A set that hits its time limit is read again in halves
    Given a store that stops every read of more than one project at its time or memory limit
    When evaluation counts five projects' outcomes
    Then it reads each refused set again as two halves, one after the other, down to single projects
    And the counts are the same as reading each project alone

  @unit
  Scenario: One project that hits its time limit fails as it does today
    Given a store that stops every read at its time limit
    When evaluation counts the outcomes of a project
    Then the count fails with the store's own timeout

  @unit
  Scenario: A set that fails for another reason is not read again
    Given a store that refuses a statement for a reason other than its limits
    When evaluation counts four projects' outcomes
    Then the count fails at once with that refusal

  @unit
  Scenario: An error message never reaches the answer
    Given stored error messages with prompt text, a provider echo and an API key
    When each message is reduced to its code
    Then each reads as a code from the closed set or "other", never as its text

  @unit
  Scenario: A message that is already a plain code keeps it
    Given a stored error message "missing_model_provider"
    When the message is reduced to its code
    Then the code is "missing_model_provider"

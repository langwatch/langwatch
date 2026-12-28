Feature: Whether a project's scheduled work may run

  A schedule outlives the people who set it up. Each scheduled process that works for a project
  asks project as it fires, and runs only while somebody in the project's organisation stands
  (ADR-209, ADR-210). Nothing is recorded when the answer is no, so the same schedule runs again
  once somebody stands.

  @unit
  Scenario: Scheduled work runs while somebody in the organisation stands
    Given a project whose organisation has a member who stands
    When a scheduled process asks whether it may run for the project
    Then it may

  @unit
  Scenario: Scheduled work stops when nobody in the organisation stands
    Given a project whose organisation's only member is suspended
    When a scheduled process asks whether it may run for the project
    Then it may not

  @unit
  Scenario: Scheduled work never runs for a project that does not exist
    Given no project has the id
    When a scheduled process asks whether it may run for the project
    Then it may not, and no standing is read

  @unit
  Scenario: Scheduled work waits when the standing cannot be read
    Given the standing of the project's organisation cannot be read
    When a scheduled process asks whether it may run for the project
    Then the read's failure reaches the process, which retries instead of running

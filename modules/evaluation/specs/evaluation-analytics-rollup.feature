Feature: Evaluation rollup rows are written in batches per project and minute
  Every settled evaluation appends one row to the per-minute evaluation rollup (ADR-034). The
  rows of one project and minute share a queue group, so a backlog of them is written with one
  insert instead of one job and one insert per evaluation. A redelivered event still counts once.

  @unit
  Scenario: Results of one project in the same minute share a queue group
    Given two results of one project that occurred in the same minute
    When their rollup jobs are grouped
    Then they land in one group, which coalesces them into one batch

  @unit
  Scenario: Results in different minutes are grouped apart
    Given two results of one project that occurred in different minutes
    When their rollup jobs are grouped
    Then they land in different groups, so a stuck minute holds back only its own rows

  @unit
  Scenario: A coalesced batch is written with one insert and the tenant's retention
    Given a batch of rollup rows of one project
    When the batch is persisted
    Then one batch insert carries every row with the project's retention

  @unit
  Scenario: A batch without a retention policy is stamped with the platform default
    Given a batch of rollup rows of a project whose retention could not be resolved
    When the batch is persisted
    Then the rows carry the platform default retention, never an indefinite one

  @unit
  Scenario: A redelivered result in a batch is counted once
    Given a batch holding a result and a later redelivery of the same result
    When the batch is persisted
    Then the batch insert carries one row for that result

Feature: The evaluator drilldown lets you filter skipped evaluations
  The trace filter sidebar shows, under an active evaluator, one row per
  outcome. Skipped evaluations have their own row next to Passed, Failed and
  Errored, so they can be filtered and are never read as passed or failed.

  @unit
  Scenario: Skipped evaluations get their own drilldown row
    Given an evaluator with skipped evaluations
    When its drilldown renders
    Then it shows a Skipped row with their count
    And clicking it filters the "skipped" verdict

  @unit
  Scenario: A server that does not count skipped evaluations shows no Skipped row
    Given evaluator aggregates without a skipped count
    When its drilldown renders
    Then no Skipped row is shown

  @integration
  Scenario: The drilldown counts each evaluation once, by its latest result
    Given an evaluation stored first as skipped and later as passed
    When the evaluator's outcome counts are read
    Then only its latest result is counted, as the filters read it

  @integration
  Scenario: An evaluation stored in two weeks is counted once
    Given an evaluation whose older version is stored in an earlier week than its latest
    When the evaluator's outcome counts are read over both weeks
    Then only its latest result is counted

  @unit
  Scenario: The drilldown reads the evaluations table once
    When the evaluator's outcome counts are read
    Then the read asks for each evaluation's latest result in one pass over the evaluations

Feature: Evaluation counts evaluator usage across the platform for a staff investigation
  A staff ops function asks evaluation which evaluator types run across every tenant over a time
  range: distinct projects, runs, errors by code and skipped runs per type. The answer carries
  counts and codes only; a stored error message is reduced to its code inside the store and the
  text never leaves it (ADR-202, amendment 2026-11-25).

  @integration
  Scenario: Each evaluator type is counted across every project
    Given evaluation runs of one evaluator type in two projects within the range
    When evaluation counts usage by evaluator type over the range
    Then the type carries 2 projects, its runs, its errors by code and its skipped count
    And no error message

  @integration
  Scenario: A revised run counts once by its latest revision
    Given a run that first errored and was then processed on a retry
    When evaluation counts usage by evaluator type
    Then the run counts once and not as an error

  @integration
  Scenario: Runs outside the range are not counted in the platform usage
    Given a run scheduled before the range starts
    When evaluation counts usage by evaluator type over the range
    Then the run is not counted

  @integration
  Scenario: One evaluator type is counted per project
    Given runs of one evaluator type in two projects within the range, one of them as a guardrail
    When evaluation counts that type's runs per project over the range
    Then each project carries its runs, errors, last run time and the evaluator ids behind them, each marked guardrail or not
    And no error message

  @integration
  Scenario: A run counts per project under the type of its latest revision
    Given a run whose later revision changed its evaluator type
    When evaluation counts each type's runs per project
    Then the run counts under its latest type only

  @unit
  Scenario: More projects than the cap mark the per-project answer truncated
    Given more projects ran one evaluator type than the per-project count answers
    When evaluation counts that type's runs per project
    Then it answers the cap's worth of projects, busiest first, marked truncated

  @integration
  Scenario: Runs of other evaluator types are not counted per project
    Given a project that ran only another evaluator type within the range
    When evaluation counts one evaluator type's runs per project
    Then the project is not answered

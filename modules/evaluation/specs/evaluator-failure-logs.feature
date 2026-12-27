Feature: An evaluator failure logs which evaluator failed and what its upstream answered

  A burst of failed evaluations is only traceable when each failure log line
  names the evaluator, the engine that ran it, the upstream's HTTP status and
  error type, and the project. A line that says only "500 Internal Server
  Error" leaves the cause unknown.

  @unit
  Scenario: An online evaluation whose evaluator service answers 500 logs the evaluator and the upstream status
    Given an online evaluation whose evaluator service answers HTTP 500
    When the evaluation fails
    Then the "Evaluation execution failed" line carries the evaluator id, its type, its engine, the upstream status 500, the error type and the project
    And it carries the error itself, which the logger states without the evaluator's answer

  @unit
  Scenario: A customer-fixable evaluator failure logs the evaluator and its engine
    Given an online evaluation whose evaluator refuses the trace's input as too large
    When the evaluation is skipped
    Then the skip line carries the evaluator id, its type, its engine, the error type and the project

  @unit
  Scenario: An evaluator that is not up yet logs the evaluator and the upstream status before the retry
    Given an online evaluation whose evaluator service answers HTTP 503
    When the evaluation is retried
    Then the retry line carries the evaluator id, its type, its engine, the upstream status 503 and the project

  @unit
  Scenario: A code evaluator whose engine cannot start logs the runtime's error type
    Given a code evaluator whose project's engine fails at start with Runtime.InvalidEntrypoint
    When the code evaluator runs
    Then the run records an error result
    And the failure line carries the evaluator id, the code engine, the upstream status, the error type Runtime.InvalidEntrypoint and the project

  @integration
  Scenario: An evaluate API run whose evaluator fails logs the evaluator and the upstream status
    Given an evaluate API call whose evaluator service answers HTTP 500
    When the run fails
    Then the "error running evaluation" line carries the evaluator type, its engine, the upstream status 500, the error type and the project

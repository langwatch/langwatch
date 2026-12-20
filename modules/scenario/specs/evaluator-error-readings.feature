Feature: An evaluator that failed with an error never reads as skipped or as a score of 0
  As a person reading the results of a scenario run
  I want evaluations that failed with an error counted apart from skipped ones
  So that a broken evaluator is not mistaken for one with nothing to read, or for a zero score

  @unit
  Scenario: An evaluation that failed with an error is counted apart from the skipped ones
    Given a run on which one evaluator passed once, was skipped once and failed with an error once
    When the evaluator results of the run are summed up
    Then the evaluator counts one skipped and one errored evaluation
    And the pass rate reads over the one verdict only

  @integration
  Scenario: The run header pill says how many evaluations failed with an error
    Given a run on which one evaluator passed twice, failed once and failed with an error once
    When the evaluator pills of the run header are read
    Then the pill of that evaluator reads "67%" and "1 error"

  @integration
  Scenario: An evaluator that only failed with errors reads its error count in the run header
    Given a run on which one evaluator failed with an error on two scenarios and read nothing else
    When the evaluator pills of the run header are read
    Then the pill of that evaluator reads "2 errors"
    And it does not read "Skipped"

  @integration
  Scenario: A score evaluator result that carries no score never reads as 0
    Given a scenario run whose score evaluator recorded a result with no score
    When the Evaluators cell of that row is read
    Then the pill of that evaluator reads "Skipped"
    And it does not read "0"
    But a result that carries a label reads its label
    And the run header names the label, or how many labels it gave

  @unit
  Scenario: A processed result with neither a pass nor a score is recorded as skipped
    Given an evaluator result that was processed but carries no pass, no score and no label
    Then the run records a skipped result with no score

Feature: Evaluations that failed with an error stay out of experiment averages
  As a person comparing experiment runs
  I want an evaluation that failed with an error left out of averages and charts
  So that a broken evaluator does not drag a score down as if it had scored 0

  @unit
  Scenario: An errored evaluation is left out of a target's average score
    Given a target whose evaluator scored 0.8 on one row and failed with an error carrying a score of 0 on another
    When the target's aggregates are computed
    Then the evaluator's average score is 0.8
    And it counts one error

  @integration
  Scenario: An errored evaluation is left out of the comparison chart averages and pass rates
    Given a run whose evaluator passed with a score of 0.8 on one row and failed with an error on another
    When the run and target chart metrics are computed
    Then the average score is 0.8
    And the pass rate is 100%

  @integration
  Scenario: An errored evaluation is left out of a group's mean score
    Given a comparison grouped by a dataset field whose group holds a scored row and a row that failed with an error
    When the group header is read
    Then the group mean reads the scored row's score only

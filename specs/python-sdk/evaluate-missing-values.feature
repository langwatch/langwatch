Feature: Evaluations accept rows with missing values
  As a Python developer running an experiment over a pandas dataset
  I want a row with an empty cell to reach the evaluator
  So that one missing value does not fail the run with a 400 or an encoding error

  @unit
  Scenario: A NaN cell is sent as null
    Given a row whose output is NaN and whose contexts hold a NaN
    When I evaluate it with langwatch.evaluation.evaluate
    Then the request body is valid JSON
    And the NaN values arrive as null

  @unit
  Scenario: Numpy and other non-JSON values are sent as their JSON form
    Given a row holding a numpy integer and an object with no JSON form
    When I evaluate it with langwatch.evaluation.evaluate
    Then the request body is valid JSON

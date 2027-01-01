Feature: Test an evaluator over the API
  As a developer working from a terminal or a coding agent
  I want to run an evaluator on rows I send with an API key
  So that I can see how it judges before an online evaluation or an experiment uses it

  The rows are judged by the run the evaluator editor uses. The spending limit, the answer's cost
  and what a key may see work as they do for a test of an online evaluation.
  See modules/evaluation/specs/online-evaluation-test-api.feature.

  Background:
    Given a project with the online evaluations editor on

  @integration
  Scenario: A key tests a saved evaluator on rows it sends
    Given a saved evaluator
    When a key sends its id with two rows and the answer each expects
    Then each row has its verdict, cost and expected answer, and the answer counts the matches
    And the answer has the limit, the total cost and the number of judge calls

  @integration
  Scenario: A key tests an evaluator that is not saved
    When a key sends an evaluator type with its settings and a row
    Then the row is judged with those settings

  @integration
  Scenario: A key tests an evaluator at a version on rows
    When a key sends an evaluator id, a version and a row
    Then the row is judged with that version

  @integration
  Scenario: Rows sent without an id are named by their place
    When a key sends two rows without an id
    Then the answers are named 1 and 2

  @integration
  Scenario: Two rows with one id are refused
    When a key sends two rows with the same id
    Then the request is refused with 422 and asks for one id a row

  @integration
  Scenario: An evaluator test that can cost money is refused without a limit
    When a key tests a judge on rows without limitUsd
    Then the request is refused with 422 and names limitUsd
    And no judge runs

  @integration
  Scenario: An evaluator test needs an evaluator
    When a key sends rows and no evaluator
    Then the request is refused with 422 and asks for one

  @integration
  Scenario: Langy's evaluator test waits for a click
    When Langy tests an evaluator on two rows with a limit of 1 USD
    Then the request is refused with langy_confirmation_required and no judge runs
    And the card names the evaluator, the two rows and the 1 USD
    And after a Yes the same request runs

  @integration
  Scenario: An evaluator that changes while its test is read is not judged
    Given Langy sends a test of an evaluator that costs nothing, so no card is shown
    When the evaluator is saved as a paid judge before the test reads it
    Then the request is refused with langy_confirmation_required and no judge runs

  @integration
  Scenario: A topic evaluator is not tested on rows
    When Langy tests a topic evaluator on rows
    Then the request is refused with 422, as topics need a whole window, and no card is shown

  @integration
  Scenario: Each missing permission refuses an evaluator test
    Given a key without evaluations:manage, traces:view or cost:view
    When it tests an evaluator
    Then the request is refused with 403 and no judge runs

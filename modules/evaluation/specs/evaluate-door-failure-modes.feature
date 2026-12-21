Feature: The evaluate and guardrail doors fail cleanly
  The REST evaluate doors (`/api/evaluations/{evaluator}/evaluate`, its two-segment form and
  `/api/guardrails/{evaluator}/evaluate`) pass an evaluator's error on to the caller, and
  never log a cut request as a server error.

  @integration
  Scenario: An evaluator error with no details reaches the caller
    Given an evaluator that answers status "error" with no details
    When the evaluate door is called
    Then it answers 200 with status "error" and the evaluator is run once

  @integration
  Scenario: A request cut by shutdown stops its evaluation without a closed-API error
    Given an evaluator still running when the request's signal aborts
    When the evaluator throws or answers an error after the abort
    Then the door records no verdict and answers a retryable 499
    And it logs one warning and no error

  @integration
  Scenario: A judge that loses its process mid-run is a stopped request, not an evaluator error
    Given an evaluator whose peer API closed while the request was still open
    When the evaluate door is called
    Then the door records no verdict and answers a retryable 499
    And it logs one warning and no error

  @integration
  Scenario: A verdict that arrives before the cut is still recorded
    Given an evaluator that finishes with a verdict just as the request's signal aborts
    When the evaluate door settles
    Then the verdict is recorded

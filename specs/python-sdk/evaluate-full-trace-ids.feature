Feature: Evaluation results carry the full trace and span ids
  As a Python developer running evaluate or async_evaluate inside a trace
  I want every request to carry the trace id and span id the trace is exported with
  So that no evaluation result goes missing from its trace

  Background:
    Given a trace whose id starts with a zero, 0af7651916cd43dd8448eb211c80319c
    And a span whose id starts with a zero, 00f067aa0ba902b7

  @unit @regression
  Scenario: The evaluate request carries the 32-character trace id and the 16-character span id
    When the evaluate request is built inside that span
    Then its trace_id is "0af7651916cd43dd8448eb211c80319c"
    And its span_id is "00f067aa0ba902b7"
    And the data sent to the evaluator carries the same two ids

  @unit @regression
  Scenario Outline: evaluate and async_evaluate send the full trace id, guardrails included
    When I call <call> inside that span with as_guardrail <guardrail>
    Then the request's trace_id is "0af7651916cd43dd8448eb211c80319c"
    And the request's span_id is the full 16-character id of the evaluation's own span

    Examples:
      | call           | guardrail |
      | evaluate       | false     |
      | evaluate       | true      |
      | async_evaluate | false     |
      | async_evaluate | true      |

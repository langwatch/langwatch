Feature: An evaluate request that is aborted mid-run stops quietly and stays retryable

  A rolling deploy lets running requests finish within its drain budget, then cuts the rest,
  which aborts each request's signal. A caller that leaves aborts it too. The evaluate doors
  hand that signal to the evaluator, so the run stops instead of calling peers the shutdown
  already closed, and the stop is logged as a warning rather than an error (#10190).

  @integration
  Scenario: A request cut by shutdown stops its evaluation without a closed-API error
    Given an evaluate or guardrail request whose evaluator is still running
    When the request's signal aborts
    Then the evaluator sees the abort through the signal it was handed
    And one "evaluation stopped" warning is logged and no error
    And no verdict is reported, so the evaluation can be retried

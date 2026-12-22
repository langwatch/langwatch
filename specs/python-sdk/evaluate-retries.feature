Feature: Retry transient evaluation failures in the Python SDK
  A judge can finish and record a cost after the caller stops waiting.

  @integration @regression
  Scenario: The Python SDK does not repeat an evaluation marked non-retryable
    Given the evaluator answers 504 with retryable set to false
    When the SDK reads the answer as JSON or as an event stream result
    Then the caller receives the error after a single request

  @integration
  Scenario: The Python SDK retries a gateway timeout without a retry hint
    Given a gateway answers 504 with an HTML page
    When the next request succeeds
    Then the caller receives the evaluation result

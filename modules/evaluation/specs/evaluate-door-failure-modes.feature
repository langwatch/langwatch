Feature: The evaluate and guardrail doors fail cleanly
  The REST evaluate doors (`/api/evaluations/{evaluator}/evaluate`, its two-segment form and
  `/api/guardrails/{evaluator}/evaluate`) answer every failure with a named cause and a hint.
  They never echo a provider body that may quote a key, never answer a generic internal error
  for a provider's own refusal, and never log a caller's bad input or a cut request as a
  server error.

  @integration
  Scenario: A guardrail whose judge key was refused answers without any part of the key
    Given a guardrail whose judge provider refuses its key with "Incorrect API key provided: sk-proj-abcd****wxyz"
    When the guardrail door is called
    Then it answers 200 with passed true and kind "evaluator_credential_invalid"
    And neither the answer nor the recorded verdict holds any part of the key

  @integration
  Scenario: An evaluator error with no details reaches the caller
    Given an evaluator that answers status "error" with no details
    When the evaluate door is called
    Then it answers 200 with status "error" and the evaluator is run once

  @integration
  Scenario: A provider refusal thrown as a plain string reaches the caller with its hint
    Given a judge that throws the string "Provider vertex_ai is not configured"
    When the evaluate door is called
    Then it answers 200 with status "error" and a hint that points to Settings > Model Providers
    And the answer is not "Internal error"

  @integration
  Scenario: A project with no key for the judge's provider gets a setup hint
    Given a judge that fails with "API key not found for openai"
    When the evaluate door is called
    Then it answers kind "evaluator_credential_invalid" with a hint that points to Settings > Model Providers

  @integration
  Scenario: Settings the evaluator rejects are a client error
    Given settings the evaluator's schema rejects
    When the evaluate door is called
    Then it answers 400 naming the setting
    And it logs a warning, not an error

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

  # An edge proxy cuts a plain request at 100 seconds with an opaque 524, after the judge was paid.
  @integration
  Scenario: A plain JSON call whose judge outlasts the wait answers a named timeout
    Given an evaluate call that does not ask for an event stream
    And a judge that is still working 95 seconds after the call started
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout"
    And the message says to send Accept text/event-stream or use online evaluations to get a grade

  @integration
  Scenario: A guardrail whose judge outlasts the wait answers the timeout with passed
    Given a guardrail call that does not ask for an event stream
    And a judge that is still working 95 seconds after the call started
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout"
    And the body carries passed true, so a caller that reads passed is not blocked by the timeout
    And a PII detection guardrail answers the same timeout with passed false

  @integration
  Scenario: An evaluate call with as_guardrail whose judge outlasts the wait answers the timeout with passed
    Given an evaluate call with as_guardrail that does not ask for an event stream
    And a judge that is still working 95 seconds after the call started
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout"
    And the body carries passed true

  @integration
  Scenario: A guardrail whose monitor is still resolving when the wait ends does not pass
    Given a guardrail call whose monitor slug is still being resolved
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout"
    And the body carries passed false, because the unresolved slug may be PII detection

  @integration
  Scenario: A judge that finishes after its plain JSON caller stopped waiting is recorded once
    Given a plain JSON evaluate call that answered 504 because its judge was slow
    When the judge finishes later with a verdict and a cost
    Then the verdict and its cost are each recorded once
    And the judge is not called again, even when its late answer is a timeout
    And a verdict the pipeline refuses at first is published again, without calling the judge again
    And so is one whose publication started before the 504 and failed after it

  @integration
  Scenario: An event stream caller still waits for a judge slower than the plain JSON limit
    Given an evaluate call that sends Accept text/event-stream
    And a judge that answers after more than 95 seconds
    When the judge answers
    Then the one result event carries the verdict

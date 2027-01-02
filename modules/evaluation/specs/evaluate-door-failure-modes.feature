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

  # A caller that reads `passed` without the status must not read a missing field as a verdict.
  @integration
  Scenario: A guardrail call whose judge outlasts the plain JSON wait still answers passed
    Given a guardrail call, on the guardrail door or the evaluate door with as_guardrail, that does not ask for an event stream
    And a judge that is still working 95 seconds after the call started
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout"
    And the answer carries passed false, as for any guardrail whose evaluator ran out of time

  @integration
  Scenario: A plain evaluate call whose judge outlasts the wait carries no passed
    Given an evaluate call without as_guardrail that does not ask for an event stream
    And a judge that is still working 95 seconds after the call started
    When 95 seconds pass
    Then it answers 504 with code "evaluation_response_timeout" and no passed field

  @integration
  Scenario: A judge that finishes after its plain JSON caller stopped waiting is recorded once
    Given a plain JSON evaluate call that answered 504 because its judge was slow
    When the judge finishes later with a verdict and a cost
    Then the verdict and its cost are each recorded once
    And the judge is not called again, even when its late answer is a timeout
    And a verdict the pipeline refuses at first is published again, without calling the judge again
    And so is one whose publication started before the 504 and failed after it

  # Released SDKs resend a 504 with no key, so the call's own content names it (issue 10938).
  @integration
  Scenario: A plain JSON call sent again after its 504 gets the first judge's answer
    Given a plain JSON evaluate call that answered 504 because its judge was slow
    When the same call is sent again, to the same evaluator with the same body
    Then no second judge starts and no second cost is recorded
    And it answers the first judge's verdict once that judge finishes, or straight away when it already has
    And it answers the same 504 when the first judge is still working at the end of its own wait

  @integration
  Scenario: Different evaluate calls at the same time each get their own judge
    Given a plain JSON evaluate call whose judge is still working
    When a call with a different body arrives
    Then it starts its own judge, as does a call to another project, evaluator or guardrail flag
    And a call answered in time that is sent again on purpose is judged again
    And so is the same call sent more than 2 minutes after the late verdict

  @integration
  Scenario: A guardrail resend gets a stored answer only from a judge that judged
    Given a plain JSON guardrail call that answered 504 because its judge was slow
    When the late judge skips or fails, and the same call is sent again
    Then the resend is judged again, so a pass from a judge that did not judge is never handed over
    And a late verdict the judge did reach is handed over without judging again
    And a resend whose own wait runs out answers the same 504 as the first call

  @unit
  Scenario: A late judge that fails lets the next resend judge again
    Given a plain JSON evaluate call whose late judge failed, reached no verdict, or whose pod stopped
    When the same call is sent again
    Then it is judged again

  @unit
  Scenario: The marks of late calls failing never stop an evaluation
    Given the store of late evaluate calls cannot be read or written
    When an evaluate call arrives
    Then it is judged as before
    And a late judge's mark lost while it runs is written again once the store is back

  @unit
  Scenario: A body too large or too deep to tell apart is judged as before
    Given an evaluate call with no declared size, over 1 MB, or nested more than 100 levels deep
    When the same call is sent again while the first judge is late
    Then it is judged as before, and its marks are never read

  @unit
  Scenario: The Python SDK does not send again an answer marked not retryable
    Given an evaluate answer with a retryable status whose body says retryable false
    When the Python SDK reads it
    Then it does not send the call again
    And a 502, 503, 504 or 524 without that flag is still sent again, up to three calls

  @integration
  Scenario: An event stream caller still waits for a judge slower than the plain JSON limit
    Given an evaluate call that sends Accept text/event-stream
    And a judge that answers after more than 95 seconds
    When the judge answers
    Then the one result event carries the verdict

  @unit
  Scenario: Contexts that are a number or a boolean are refused by the field's name
    Given an evaluate call whose contexts or expected contexts are a number, a boolean or a list that holds one
    When the call's fields are read
    Then it is refused with "contexts must be a text or a list of texts", or the same for expected contexts

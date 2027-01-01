Feature: The control plane evaluates guardrails for the gateway

  The Go data plane calls POST /api/internal/gateway/guardrail/check once per
  direction per request. The control plane runs the evaluators bound to the
  guardrails the virtual key references and returns a single aggregated verdict.

  The wire shape is fixed by contract.md 4.6. Both sides must agree on it, and a
  disagreement must fail loudly rather than quietly allowing traffic through.

  See specs/ai-gateway/_shared/contract.md 4.6 and 7b.
  Data-plane behaviour on receiving a verdict lives in guardrails.feature.

  Background:
    Given a project with an evaluator bound to an enabled AS_GUARDRAIL monitor
    And a gateway guardrail "pii-detector" on that evaluator in the request direction

  Rule: The request and response wire shapes are the ones in the contract

    @integration
    Scenario: the endpoint accepts the directions the gateway actually sends
      When the gateway posts a check with direction "request"
      Then the endpoint accepts it
      And the verdict names a decision of "allow", "block" or "modify"

    @integration
    Scenario Outline: every contract direction is accepted
      When the gateway posts a check with direction "<direction>"
      Then the endpoint accepts it

      Examples:
        | direction    |
        | request      |
        | response     |
        | stream_chunk |

    @integration
    Scenario: a direction outside the contract is rejected
      When the gateway posts a check with direction "sideways"
      Then the endpoint responds 400 with code "validation_error"

    @integration
    Scenario: the verdict field is named decision, not action
      When the gateway posts a check that a guardrail blocks
      Then the response body has a "decision" field equal to "block"
      And the response body has "reason" and "policies_triggered" fields

    @unit
    Scenario: the data plane and the control plane agree on the wire shape
      Given the Go client's guardrail response struct
      And the control plane's guardrail response schema
      Then both name the verdict field "decision"
      And both accept the same decision values
      # A mismatch here silently allows every request, because an unknown
      # verdict falls through to the allow default. Pin it with a test on
      # both sides rather than trusting review.

  Rule: A blocked guardrail actually blocks the request

    @integration
    Scenario: an evaluator that fails the content blocks the request
      Given the bound evaluator returns passed=false with details "PII detected: email"
      When the gateway posts a request-direction check
      Then the decision is "block"
      And the reason is "PII detected: email"
      And policies_triggered names the guardrail

    @unit
    Scenario: a refused answer is not quoted in its refusal
      Given a guardrail on the answer or on a streamed chunk
      And its evaluator returns passed=false, with a text that quotes the answer
      When the gateway posts the check
      Then the decision is "block"
      And the reason is that the guardrail, by its name, blocked the answer
      And failed_open is empty
      And no part of the evaluator's own text is in the verdict

    @unit
    Scenario Outline: an answer without a verdict is refused without the evaluator's text
      Given a fail-closed guardrail on the answer, set up on its evaluator
      And the evaluator <outcome>, with a text that quotes the answer
      When the gateway posts the check
      Then the decision is "block", marked as no verdict
      And the reason names the guardrail and says that it "<reason>"
      And failed_open is empty
      And no part of the evaluator's own text is in the verdict

      Examples:
        | outcome                             | reason                            |
        | errors                              | could not run                     |
        | skips the answer                    | did not judge the call            |
        | gives no pass, fail, score or label | got no pass, fail, score or label |

    @unit
    Scenario Outline: a streamed chunk without a verdict goes through without the evaluator's text
      Given a guardrail on streamed chunks, set up on its evaluator
      And the evaluator <outcome>, with a text that quotes the chunk
      When the gateway posts the check
      Then the decision is "allow"
      And the reason names the guardrail and says that it "<reason>"
      And failed_open names the guardrail with the same reason
      And no part of the evaluator's own text is in the verdict

      Examples:
        | outcome                             | reason                            |
        | errors                              | could not run                     |
        | skips the chunk                     | did not judge the call            |
        | gives no pass, fail, score or label | got no pass, fail, score or label |

    @unit
    Scenario: an answer that a monitor's evaluator skips goes through without a reason
      Given a guardrail on the answer or on a streamed chunk, set up on a monitor
      And its evaluator skips, with a text that quotes the answer
      When the gateway posts the check
      Then the decision is "allow"
      And there is no reason and failed_open is empty

    @unit
    Scenario: PII detection that is not paid for keeps LangWatch's own text on an answer
      Given a guardrail that runs PII detection on the answer or on a streamed chunk
      And PII detection is skipped because it is not paid for
      When the gateway posts the check
      Then the decision is "allow"
      And the reason and failed_open have LangWatch's fixed text

    @unit
    Scenario: a refused request keeps the evaluator's reason
      Given a guardrail on the request whose evaluator fails it with a reason
      When the gateway posts the check
      Then the reason is the evaluator's own text

    @integration
    Scenario: an evaluator that passes allows the request
      Given the bound evaluator returns passed=true
      When the gateway posts a request-direction check
      Then the decision is "allow"

    @integration
    Scenario: a skipped evaluator does not block
      Given the bound evaluator returns status "skipped"
      When the gateway posts a request-direction check
      Then the decision is "allow"

  Rule: Failure mode decides what an evaluator error means

    @integration
    Scenario: a fail-closed guardrail blocks when its evaluator errors
      Given the guardrail's failure mode is FAIL_CLOSED
      And the bound evaluator returns status "error"
      When the gateway posts a request-direction check
      Then the decision is "block"
      And the reason explains that the guardrail could not be evaluated
      And the reason holds none of the evaluator's own message

    # A judge whose provider key expired blocked live traffic with the provider's
    # exception as the reason, which can quote part of the key.
    @unit
    Scenario: a fail-closed guardrail whose judge key is rejected blocks with a named reason and no key text
      Given the guardrail's failure mode is FAIL_CLOSED
      And the bound evaluator returns an error saying its provider rejected the API key
      When the gateway posts a request-direction check
      Then the decision is "block" and says no guardrail had a verdict
      And the reason names the guardrail, the kind evaluator_credential_invalid and the model provider settings
      And the reason holds no part of the key or the provider's message

    @unit
    Scenario: a guardrail whose check cannot run on the server names what is missing
      Given the guardrail's failure mode is FAIL_CLOSED
      And the server has no NLP service, no Python, or running code switched off
      When the gateway posts a request-direction check
      Then the decision is "block"
      And the reason says what the server is missing

    @unit
    Scenario: a fail-open guardrail whose judge key is rejected lets the request through
      Given the guardrail's failure mode is FAIL_OPEN
      And the bound evaluator returns an error saying its provider rejected the API key
      When the gateway posts a request-direction check
      Then the decision is "allow"

    @integration
    Scenario: a fail-open guardrail allows when its evaluator errors
      Given the guardrail's failure mode is FAIL_OPEN
      And the bound evaluator returns status "error"
      When the gateway posts a request-direction check
      Then the decision is "allow"

    @unit
    Scenario: a guardrail that failed open is reported with its allow
      Given the control plane allows a check and names a guardrail that failed open, with the reason
      When the data plane reads the verdict
      Then it is an allow that carries the guardrail's id and the reason

    @unit
    Scenario: a guardrail that failed open is recorded on the span
      Given a verdict that allows because a guardrail failed open
      When the data plane applies it
      Then the request proceeds
      And the span carries "langwatch.guardrail.fail_open" and the reason

  Rule: Several guardrails aggregate into one verdict

    @integration
    Scenario: any blocking guardrail blocks the whole check
      Given two guardrails in the request direction
      And the first returns passed=true and the second returns passed=false
      When the gateway posts a request-direction check
      Then the decision is "block"
      And policies_triggered names only the guardrail that failed

    @integration
    Scenario: guardrails from another project are never evaluated
      Given a guardrail id belonging to a different project
      When the gateway posts a check naming that id
      Then that guardrail is not evaluated
      And the decision is "allow"

    @integration
    Scenario: an archived guardrail is not evaluated
      Given the guardrail is archived
      When the gateway posts a request-direction check
      Then that guardrail is not evaluated

  Rule: The data plane fails closed unless the key opts out

    @unit
    Scenario: the check endpoint being unreachable blocks by default
      Given the control plane cannot be reached
      And the virtual key has not opted into fail-open for the request direction
      When the data plane evaluates request-direction guardrails
      Then the request is blocked
      And the error says the request may be retried
      # Guardrails that silently stop enforcing when the control plane is down
      # are worse than no guardrails, because the UI still shows them as on.

    @unit
    Scenario: a key that opted into fail-open passes traffic through
      Given the control plane cannot be reached
      And the virtual key has opted into fail-open for the request direction
      When the data plane evaluates request-direction guardrails
      Then the request proceeds
      And the degradation is recorded on the span

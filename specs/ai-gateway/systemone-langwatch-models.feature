Feature: The gateway's System One endpoint answers questions about a text with LangWatch Instant or Evals
  As a developer who needs fast answers about a text
  I want POST /v1/systemone on the gateway with my LangWatch API key
  So that I get a verdict per question, yes or no with a probability, a score or a category
  And so each call is charged as an Instant Evals judgement is today

  # The call goes to the metered judge (InstantEvalJudgeApi.judge), never classify.
  # Idempotency-Key is refused (400 operation_unsupported) until replays have a stored
  # answer (follow-up), so no caller believes a retry is safe. x-langwatch-route is set by the door from what answered: on Instant
  # "decision", "escalated" or "fallback"; "llm" for Evals. New gateway error code: operation_unsupported.
  # Instant answers on the classifier; Evals goes through the judge router.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And a LangWatch API key that may call LangWatch models

  @unit
  Scenario: A System One call on Instant returns a verdict per question
    When the client POSTs /v1/systemone with model "langwatch/instant-preview", a text and two questions
    Then the call goes to the control plane's LangWatch models door as operation "systemone"
    And the response holds one verdict per question
    And the response has the header "x-langwatch-route" set to "decision" and a usage cost

  @unit
  Scenario: A System One call on Evals goes through the judge router
    When the client POSTs /v1/systemone with model "langwatch/evals-preview", a text and a score question
    Then the judge router answers the question
    And the response holds the score and its usage cost

  @unit
  Scenario: With routed Instant on, a yes or no System One call on Instant sends the search route
    Given the routed Instant flag is on for the key's project within its organization
    And the judge says the call routes: every question yes or no, at most 20, a table that reaches an LLM
    When a System One call on Instant asks only yes or no questions
    Then the metered judge is asked once with the "search" route
    And the response has the same fields and model id as an unrouted one
    And a score or category question, a mix, or the flag off, is asked with no route

  @unit
  Scenario Outline: A routed Instant call says how it was answered
    Given the routed Instant flag is on for the key's project within its organization
    And the judge answers a yes or no System One call on Instant <how>
    When the response comes back
    Then the response has the header "x-langwatch-route" set to "<route>"
    And its usage has "escalated" <escalated> and "fallback" <fallback>
    And no usage field names a backend or a provider model
    And the door logs one line for the judged call with the routing flags, each leg's time and any time limit hit, never the text or a key

    Examples:
      | how                                                          | route     | escalated | fallback |
      | with the decision model alone                                | decision  | false     | false    |
      | with a second decision model and no LLM                      | decision  | false     | false    |
      | after escalating an unsure question to an LLM                | escalated | true      | false    |
      | on a gate's hard branch, straight to an LLM                  | escalated | true      | false    |
      | after an escalation timed out and its fallback answered      | fallback  | true      | true     |

  @unit
  Scenario: A System One call on Instant that the judge could not finish is charged what it names
    Given the routed Instant flag is on and the judge charged a routed call that gave no answer
    When the call is answered
    Then it is refused with 422 and usage names the charge, as for an unrouted call

  @unit
  Scenario: The old Instant id is answered as Instant
    When the client POSTs /v1/systemone with model "langwatch/instant-evals"
    Then it is answered as "langwatch/instant-preview"

  @unit
  Scenario: An unknown LangWatch model is refused by name
    When the client POSTs /v1/systemone with model "langwatch/nope"
    Then the call is refused with code "model_not_allowed"

  @unit
  Scenario: A System One call is charged once as an Instant Evals judgement
    When a System One call on Instant with 600 input tokens is answered
    Then exactly one priced fact is recorded for the key's project at 600 input tokens times the Instant rate times its markup
    And the gateway writes no dispatch spend row for the call

  @unit @integration @regression
  Scenario: A System One call's spend row keeps the output tokens its answer reports
    When a System One call on Instant is answered with 600 input tokens and 7 output tokens
    Then its priced fact carries 7 output tokens beside its 600 input tokens
    And the gateway spend row stores 7 output tokens
    And its price and cost are the same as before this change
    And a fact written before this change, with no output tokens, still writes its row with 0

  @unit
  Scenario: A System One call's spend row names the public model the client called
    When a System One call on Instant, on its old id "langwatch/instant-evals", or on Evals is answered
    Then the judge is asked to record its spend under "langwatch/instant-preview", "langwatch/instant-preview" or "langwatch/evals-preview"
    And rows written before this change keep the internal name they were written with

  @unit
  Scenario: A System One call counts toward Instant Evals usage like any judgement
    Given the organization has used its free Instant Evals budget and no subscription prices Instant Evals
    And the release flag "release_model_credits" is off for the organization (credits-required.feature covers it on)
    When the client POSTs /v1/systemone
    Then the response is 402 with code "budget_exceeded"
    And the message names LangWatch models, not Instant Evals or a classifier
    And nothing is charged

  @unit
  Scenario: A malformed System One body is refused and not charged
    When the client POSTs /v1/systemone with no questions
    Then the response is 400
    And nothing is charged

  @unit
  Scenario: A score question without its range is refused by name
    When the client POSTs /v1/systemone with a score question "q1" that has no "min" or "max"
    Then the response is 400
    And the message says score question "q1" needs min and max
    And nothing is charged

  @unit
  Scenario: The gateway keeps the reason LangWatch gives when it refuses a System One call
    Given LangWatch refuses the call with code "hosted_service_unavailable" and a message
    When the client POSTs /v1/systemone
    Then the response carries LangWatch's code and message

  @unit
  Scenario: A System One call asking to stream is refused by name
    When the client POSTs /v1/systemone with "stream" true
    Then the call is refused with code "operation_unsupported"

  @unit
  Scenario: A virtual key cannot call System One on a LangWatch model
    Given a virtual key with an OpenAI provider and LangWatch models switched off
    When the client POSTs /v1/systemone with model "langwatch/instant-preview"
    Then the call is refused with code "model_not_allowed"

  @unit
  Scenario: A LangWatch key cannot reach a provider model through System One
    When the client POSTs /v1/systemone with model "typesafe/jev-1.14.0" and a LangWatch key
    Then the call is refused with code "model_not_allowed"
    And neither LangWatch nor any provider is called

  @unit
  Scenario: A virtual key's System One call on a provider model goes to its provider, not to LangWatch
    Given a virtual key with a TypeSafe provider
    When the client POSTs /v1/systemone with model "typesafe/jev-1.14.0"
    Then the TypeSafe provider answers the call

  @unit
  Scenario: A System One call the judge could not answer still names what it was charged
    Given the judge router spent tokens on the call but could not answer it
    When the client POSTs /v1/systemone
    Then the response is 422 with code "model_call_incomplete"
    And the refusal's usage carries the cost that was charged

  @unit
  Scenario: A System One call the model refused asks for another model
    Given a call on Evals, or a routed call on Instant, whose last model refused the text
    When the client POSTs /v1/systemone
    Then the response is 422 with code "model_call_incomplete"
    And its message says the model refused the text and to try another model, never to retry
    And it names the cost that was charged, or says nothing was
    And the door's log line counts the refused questions by backend

  @unit
  Scenario: A plain Instant call answers 200 and leaves a refused question out
    Given a call on Instant that one model answers, and that model refused some or all questions
    When the client POSTs /v1/systemone
    Then the response is 200 with the verdicts of the other questions and the usage
    And a refused question has no verdict in it

  @unit
  Scenario: A System One call stopped at the door's time limit names what it was charged
    Given the judge router paid for some of its calls before the door's time limit
    When the client POSTs /v1/systemone
    Then the response is 422 with code "model_call_incomplete"
    And the refusal's usage carries the cost that was charged

  @unit
  Scenario: A System One call that could not be answered and cost nothing can be retried
    Given the judge could not answer the call and spent nothing
    When the client POSTs /v1/systemone
    Then the call is refused with code "hosted_service_unavailable"
    And nothing is charged

  @unit
  Scenario: A LangWatch model that did not answer in time never says nothing was charged
    Given a call whose model was given up on before it answered, so what it cost is not known yet
    When the client called System One, decisions or chat completions
    Then a call charged nothing so far is refused with 503 "hosted_service_unavailable", saying it may already have been charged or may be soon
    And a call already charged is answered 422 "model_call_incomplete" with its usage so far, saying more may follow

  @unit
  Scenario: A System One call on Evals is capped at 20 questions
    When the client POSTs /v1/systemone with model "langwatch/evals-preview" and 21 questions
    Then the response is 400
    And nothing is charged

  @unit
  Scenario: A System One call carrying an Idempotency-Key is refused before it runs
    When the client POSTs /v1/systemone with a LangWatch key and the header "Idempotency-Key"
    Then the response is 400 with code "operation_unsupported"
    And the message names Idempotency-Key and says replay is not supported yet
    And LangWatch is not called and nothing is charged

  @unit
  Scenario: The same System One call sent twice without an Idempotency-Key runs and is charged twice
    When the client POSTs the same System One call twice without an Idempotency-Key
    Then the model answers both calls
    And two priced facts are recorded

  @unit
  Scenario: A virtual key's System One call on a provider model keeps working with an Idempotency-Key
    Given a virtual key with a TypeSafe provider
    When the client POSTs /v1/systemone with model "typesafe/jev-1.14.0" and the header "Idempotency-Key"
    Then the TypeSafe provider answers the call

  # Regression for #10598: the control plane's door judged the gateway's own call, which names no
  # person, and refused it whenever mail was configured. ADR-220 decision 11.
  @integration
  Scenario: With mail configured, a LangWatch models call is served when the project's organization holds a confirmed member
    Given the installation sends email
    And the organization holding the key's project has a member with a confirmed address
    When the client POSTs /v1/systemone
    Then the call is answered
    And the door asked about the organization of the project the gateway signed, not about the gateway

  @integration
  Scenario: With mail configured, a LangWatch models call is refused when the project's organization holds no confirmed member
    Given the installation sends email
    And the organization holding the key's project has no member with a confirmed address
    When the client POSTs /v1/systemone
    Then the call is refused with code "email_confirmation_required"
    And nothing is charged

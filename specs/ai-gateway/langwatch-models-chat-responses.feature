Feature: LangWatch models answer an OpenAI client in its own JSON schema
  As a developer with an OpenAI client
  I want to call langwatch/evals-preview, langwatch/instant-preview or langwatch/judge-preview on
  /v1/chat/completions or /v1/responses with my own json_schema
  So that I get a verdict in my shape by changing only the base URL and the model

  # A JSON schema is required: Instant and Evals answer with a probability, not prose, so a
  # free-text answer would misrepresent them. No streaming and no Idempotency-Key in this change.
  # Who writes the answer: modules/instant-eval-judge/adrs/004-a-completion-answers-in-the-callers-schema.md

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And a LangWatch key that may call LangWatch models

  # ============================================================================
  # The gateway
  # ============================================================================

  @unit
  Scenario: A LangWatch key's chat completion on a LangWatch model goes to LangWatch
    When the client POSTs /v1/chat/completions with model "langwatch/evals-preview"
    Then the call goes to the LangWatch models door as the "chat" operation, not to a provider

  @unit
  Scenario: A LangWatch key's Responses call on a LangWatch model goes to LangWatch
    When the client POSTs /v1/responses with model "langwatch/judge-preview"
    Then the call goes to the LangWatch models door as the "responses" operation, not to a provider

  @unit
  Scenario: Instant on chat honours the project's routed Instant flag
    When a chat completion on "langwatch/instant-preview" reaches the models door
    Then the completion is asked with the project's routed Instant flag and every-call flag, read as System One reads them
    And a call on Evals or Judge never reads the flag

  @unit
  Scenario: A completion stopped after a paid leg answers what it was charged
    Given the judge stops after an LLM leg it paid for, which reported input and output tokens
    When a chat completion reaches the models door
    Then the answer is 422 "model_call_incomplete"
    And its usage names that leg's input tokens, output tokens and price

  @unit
  Scenario: Chat and Responses are refused where the organisation does not have LangWatch models
    Given the organisation's "release_langwatch_models_api" release is off, or could not be read
    When a chat completion or Responses call reaches the models door
    Then it is refused with 400 "model_not_allowed", or 503 "hosted_service_unavailable" when unread
    And neither the payer nor the judge is asked

  @unit
  Scenario: A streamed chat completion or Responses call on a LangWatch model is refused by name
    When the client POSTs /v1/chat/completions or /v1/responses with model "langwatch/evals-preview" and "stream" true
    Then the call is refused with code "operation_unsupported"
    And LangWatch is not called

  @unit
  Scenario: A chat completion on a LangWatch model carrying an Idempotency-Key is refused before it runs
    When the client POSTs /v1/chat/completions with model "langwatch/evals-preview" and an Idempotency-Key
    Then the call is refused with code "operation_unsupported"
    And LangWatch is not called

  @unit
  Scenario: A LangWatch key cannot reach a provider model through chat completions or Responses
    When the client POSTs /v1/chat/completions or /v1/responses with model "gpt-5-mini" and a LangWatch key
    Then the call is refused with code "model_not_allowed"
    And neither LangWatch nor any provider is called

  @unit
  Scenario: A virtual key's chat completion naming a langwatch model keeps its provider route
    Given a virtual key holding a "langwatch" managed models provider
    When the client POSTs /v1/chat/completions or /v1/responses with model "langwatch/gpt-5-mini", streamed or not
    Then the call is dispatched to the "langwatch" provider as today
    And the LangWatch models door is not called

  # ============================================================================
  # The door: chat completions
  # ============================================================================

  @unit
  Scenario: A schema a decision can fill is answered by a decision in that schema
    Given a json_schema whose only field is a boolean "passed" described as "True when the reply is polite."
    When the client calls chat completions on "langwatch/evals-preview" and the decision says 0.94
    Then the message content is the JSON text {"passed": true} in the caller's schema
    And the header "x-langwatch-route" is "decision"
    And usage names the prompt tokens, the completion tokens and "cost_usd"

  @unit
  Scenario: A schema only an LLM can write is written by an LLM on Evals and Judge
    Given a json_schema that requires a "reasoning" text
    When the client calls chat completions on "langwatch/evals-preview" or "langwatch/judge-preview"
    Then the message content is the LLM's JSON, valid in the caller's schema
    And the header "x-langwatch-route" is "llm"

  @unit
  Scenario: Instant refuses a schema only an LLM can write, and charges nothing
    Given a json_schema that requires a "reasoning" text
    When the client calls chat completions on "langwatch/instant-preview"
    Then the call is refused with code "schema_needs_llm", naming Evals or Judge
    And nothing is charged

  @unit
  Scenario: A chat completion without a JSON schema is refused by name and charges nothing
    When the client calls chat completions on "langwatch/evals-preview" with no response_format, or with type "text" or "json_object"
    Then the call is refused with code "json_schema_required"
    And nothing is charged

  @unit
  Scenario: A json_schema over the size limits is refused by name before the payer is asked
    Given a json_schema with more than 500 values (a $ref counted as a copy of its target), nested more than 128 levels deep, or longer than 64 KiB
    When the client calls chat completions or Responses on "langwatch/evals-preview"
    Then the call is refused with code "json_schema_too_large", naming the limit it broke
    And the payer and the judge are not asked, and nothing is charged

  @unit
  Scenario: A json_schema that refers to itself or outside itself is refused by name
    Given a json_schema with a $ref to itself, to another document, to an anchor, to nothing, or written as anything but a plain pointer
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is refused with code "json_schema_unsupported"
    And the payer and the judge are not asked, and nothing is charged

  @unit
  Scenario: A json_schema nested far too deep is refused by name, not by a crash
    Given a json_schema nested 10,000 levels deep
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is refused with code "json_schema_too_large"

  @unit
  Scenario: A json_schema at the size limits is answered
    Given a json_schema of exactly 500 values
    When the client calls chat completions on "langwatch/evals-preview"
    Then the judge is asked the completion

  @unit
  Scenario: An answer that could not be written in the schema names what it was charged
    Given the backend answered but nothing valid in the caller's schema came of it
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is answered as incomplete with the usage it was charged

  @unit
  Scenario: A chat completion the model refused asks for another model
    Given the model refused the text and was charged for it
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is answered as incomplete with the usage it was charged
    And the message says the model refused the text and to try another model
    But a refusal that charged nothing says so, still with 422 and no retry

  @unit
  Scenario: A chat completion LangWatch models could not answer charges nothing and says so as System One does
    Given the judge gave no answer and charged nothing
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is refused with 503 "hosted_service_unavailable" and no usage

  @unit
  Scenario: A message part that is not text is refused before anything is charged
    When the client sends an image part on chat completions or Responses to "langwatch/evals-preview"
    Then the call is refused with code "invalid_request" and the judge is not asked

  @unit
  Scenario: The PII model is not answered on chat completions or Responses
    When the client calls chat completions or Responses on "langwatch/pii-redaction-1"
    Then the call is refused with code "model_not_allowed"

  # ============================================================================
  # The door: Responses
  # ============================================================================

  @unit
  Scenario: A Responses call with a json_schema text format answers output_text in that schema
    Given instructions, an input of text or of message items, and text.format of type "json_schema"
    When the client calls Responses on "langwatch/evals-preview" or "langwatch/judge-preview"
    Then the response holds one assistant message whose output_text is JSON valid in the caller's schema
    And usage names the input tokens, the output tokens and "cost_usd"

  @unit
  Scenario: A Responses call without a json_schema text format is refused by name and charges nothing
    When the client calls Responses on "langwatch/judge-preview" with no text.format, or a "text" one
    Then the call is refused with code "json_schema_required"
    And nothing is charged

  # ============================================================================
  # Paying
  # ============================================================================

  @integration
  Scenario: An answered chat completion is asked of the judge billed as a model call
    Given an organization with prepaid credits
    When the client calls chat completions on "langwatch/evals-preview" through the door
    Then the judge is asked one completion under "langwatch/evals-preview", billed as a model call
    And the answer's "cost_usd" is the price the judge recorded
    # The judge writes that one spend row: instant-eval-judge-completion.feature,
    # "A paid completion writes one spend row at the answer's price".

  @integration
  Scenario: An answered Responses call is asked of the judge billed as a model call
    Given an organization with prepaid credits
    When the client calls Responses on "langwatch/judge-preview" through the door
    Then the judge is asked one completion under "langwatch/judge-preview", billed as a model call

  @unit
  Scenario: A chat completion is paid by the same payer a System One call has
    Given an organization paid for by prepaid credits, by a monthly bill or by a licence
    When the client calls chat completions on "langwatch/evals-preview"
    Then the payer is asked first, as for System One, and a paid call is billed as a model call

  @unit
  Scenario: A chat completion from an organization that cannot pay is refused before anything is charged
    Given an organization with no credits, no monthly bill and no licence
    When the client calls chat completions on "langwatch/evals-preview"
    Then the call is refused with code "credits_required"
    And the judge is not called

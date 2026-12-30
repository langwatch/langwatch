Feature: The TypeScript SDK's models helper calls LangWatch models from the same API key
  As a developer who already sends traces with LANGWATCH_API_KEY
  I want langwatch.models to list LangWatch models and call Decisions and PII
  So that I need no second SDK and no second key for what the OpenAI SDK lacks

  # Chat stays on the OpenAI SDK pointed at the gateway. The helper calls the AI gateway's
  # GET /v1/models, POST /v1/decisions and POST /v1/pii/detect|redact with the key as a Bearer
  # token (specs/ai-gateway/langwatch-models-api-key-door.feature). Issue #10860.
  # Gateway address: LANGWATCH_GATEWAY_URL, else the Cloud gateway for the Cloud endpoint, else
  # the local gateway for a localhost endpoint; any other endpoint must name its gateway, so a
  # key is never sent to a host its owner did not choose.

  Background:
    Given a LangWatch client built with an API key

  @unit
  Scenario: Listing the models returns each LangWatch model with its price
    Given the gateway lists "langwatch/evals-preview" priced per token and "langwatch/pii-redaction-1" priced per character
    When I call langwatch.models.list()
    Then the client GETs /v1/models on the gateway with the API key as a Bearer token
    And I get both models with their pricing as the gateway sent it

  @unit
  Scenario: Deciding sends the model, the state and the questions to Decisions
    When I call langwatch.models.decide with a model, a state text and one predicate question
    Then the client POSTs /v1/decisions with the model, the state as "input" and the questions
    And I get the gateway's answers

  @unit
  Scenario: Detecting personal data sends the text to the PII detect route
    When I call langwatch.models.pii.detect with a text
    Then the client POSTs /v1/pii/detect with the text
    And I get the entities the gateway found

  @unit
  Scenario: Redacting personal data sends the text to the PII redact route
    When I call langwatch.models.pii.redact with a text
    Then the client POSTs /v1/pii/redact with the text
    And I get the redacted text the gateway answered

  @unit
  Scenario: A gateway refusal reaches the caller with its code and message
    Given the gateway answers 402 with code "credits_exhausted" and a message
    When I call langwatch.models.decide
    Then a ModelsApiError is thrown carrying status 402, code "credits_exhausted" and the message

  @unit
  Scenario: A charged call is sent once and never retried
    Given the gateway answers 500 to a Decisions call
    When I call langwatch.models.decide
    Then the gateway received exactly one call

  @unit
  Scenario: LANGWATCH_GATEWAY_URL names the gateway
    Given LANGWATCH_GATEWAY_URL is "https://gateway.example.com/"
    When I call langwatch.models.list()
    Then the client GETs https://gateway.example.com/v1/models

  @unit
  Scenario: The Cloud endpoint uses the Cloud gateway and a local endpoint the local gateway
    Given no gateway address is set
    When the endpoint is https://app.langwatch.ai, or http://localhost:5560
    Then the helper calls https://gateway.langwatch.ai, or http://localhost:5563

  @unit
  Scenario: A self-hosted endpoint with no gateway address is refused before any call
    Given the endpoint is https://langwatch.internal.example.com and no gateway address is set
    When I call langwatch.models.list()
    Then an error names LANGWATCH_GATEWAY_URL
    And no request is sent, so the key never leaves for a host its owner did not choose

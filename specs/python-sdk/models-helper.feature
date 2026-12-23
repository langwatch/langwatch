Feature: The Python SDK's models helper calls LangWatch models from the same API key
  As a developer who already sends traces with LANGWATCH_API_KEY
  I want langwatch.models to list LangWatch models and call Decisions and PII
  So that I need no second SDK and no second key for what the OpenAI SDK lacks

  # Same helper as specs/typescript-sdk/models-helper.feature. Chat stays on the OpenAI SDK.
  # The helper calls the AI gateway with the key as a Bearer token. Issue #10860.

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
    Then a LangWatchApiError is raised carrying status 402, code "credits_exhausted" and the message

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

  @unit
  Scenario: langwatch.models is the helper even after its module was imported
    Given the module that holds the helper was imported directly
    When I read langwatch.models
    Then I get the models helper, not the module

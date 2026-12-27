Feature: The gateway lists LangWatch's own models with their prices
  As a developer pointing an OpenAI client at the LangWatch gateway
  I want GET /v1/models to list the LangWatch models I can call, with their prices
  So that I can find them like any other model
  And so every model listed is a model my key can call

  # New gateway error code: operation_unsupported (today only a provider_config_invalid
  # problem, services/aigateway/domain/errors.go:272), for a LangWatch model on a route
  # it does not answer. Chat completions and Responses on LangWatch models answer in the caller's
  # JSON schema (langwatch-models-chat-responses.feature); Judge is listed since it can answer there.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization

  @unit
  Scenario: The model list shows the LangWatch models a LangWatch key can call, with their prices
    Given a LangWatch key that may call LangWatch models
    When the client GETs /v1/models
    Then the list holds "langwatch/instant-preview", "langwatch/evals-preview", "langwatch/judge-preview" and "langwatch/pii-redaction-1", each owned by "langwatch"
    And "langwatch/instant-preview" has pricing input_per_1m_tokens_usd 0.0546 and output_per_1m_tokens_usd 0
    And "langwatch/evals-preview" has pricing input_per_1m_tokens_usd 0.37 and output_per_1m_tokens_usd 0
    And "langwatch/judge-preview" has pricing input_per_1m_tokens_usd 0.24 and its tiers
    And "langwatch/pii-redaction-1" has pricing per_1m_characters_usd 0.5

  @unit
  Scenario: A tiered listed price reaches the gateway with its tiers beside the first one
    Given a LangWatch model offered on the gateway whose listed price is in tiers by input size
    When the managed model key's configuration is built
    Then its pricing carries every tier: the input tokens it applies below, its input price, and its route pricing version or the day it is charged from
    And input_per_1m_tokens_usd is the first tier's price, so a gateway that reads no tiers lists that

  @unit
  Scenario: The model list shows a tiered price as its tiers
    Given the gateway configuration lists "langwatch/judge-preview" with two tiers
    When the client GETs /v1/models
    Then its pricing holds input_per_1m_tokens_usd 0.24 and both tiers, the second charged from "2027-01-01"

  @unit
  Scenario: The model list shows the old Instant id as an alias
    Given a LangWatch key that may call LangWatch models
    When the client GETs /v1/models
    Then the list holds "langwatch/instant-evals" with the same pricing as "langwatch/instant-preview"

  @unit
  Scenario: Every LangWatch model in the list can be called with the same key
    Given a LangWatch key that may call LangWatch models
    When each LangWatch model in /v1/models is called on its endpoint with that key
    Then none is refused for its model

  @unit
  Scenario: The model list hides LangWatch models from a virtual key
    Given a virtual key with an OpenAI provider and LangWatch models switched off
    When the client GETs /v1/models
    Then no model from the hosted list is in the list

  @unit
  Scenario: A messages call naming a LangWatch model is refused by name
    Given a LangWatch key that may call LangWatch models
    When the client POSTs /v1/messages with model "langwatch/evals-preview"
    Then the call is refused with code "operation_unsupported", naming the routes that answer it
    And no provider receives the call

  @unit
  Scenario: A decisions call naming a LangWatch model is answered by LangWatch
    Given a LangWatch key that may call LangWatch models
    When the client POSTs /v1/decisions with model "langwatch/instant-preview"
    Then the call goes to the LangWatch models door, not to OpenAI

  @unit
  Scenario: A self-hosted install's managed model call is unchanged
    Given a licence token on a connected install
    When the install sends a chat call with model "langwatch/gpt-5-mini"
    Then the call is forwarded to the LangWatch upstream as today
    And its spend is rated at the gpt-5-mini price as today

  @unit
  Scenario: The model list marks the Evals price as an average
    When the client GETs /v1/models with the key
    Then "langwatch/evals-preview" has pricing with "is_average" true and the pricing version it came from
    And "langwatch/instant-preview" has pricing with "is_average" false

  @unit
  Scenario: A LangWatch models call longer than the usual control-plane limit is still answered
    Given the control plane's LangWatch models door takes longer than 10 seconds to answer
    When the client POSTs /v1/systemone
    Then the door's answer reaches the client

  @unit
  Scenario: A bad signature on the LangWatch models door is refused
    When a call reaches the control plane's LangWatch models door with a wrong signature
    Then the response is 401
    And nothing is judged or charged

  @unit
  Scenario: The gateway names the failure when the LangWatch models door is down
    Given a LangWatch key that may call LangWatch models
    And the control plane's LangWatch models door does not answer in time
    When the client POSTs /v1/systemone
    Then the call is refused with code "hosted_service_unavailable"
    And the message says the call may already have been charged or may be soon, and that a retry is charged separately
    And the gateway records no spend of its own for the call

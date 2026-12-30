Feature: Doubleword model provider

  Doubleword hosts open-weight models (DeepSeek, Qwen, GLM, Kimi and others)
  behind an OpenAI-compatible API at https://api.doubleword.ai/v1. A
  customer adds it with an API key only, the same way as DeepSeek, and calls
  its models as "doubleword/<model>".

  Doubleword model ids carry the vendor's own slash and casing
  ("deepseek-ai/DeepSeek-V4.1-Flash-1017", "Qwen/Qwen3-Embedding-8B"), so every
  place that reads "doubleword/<model>" splits on the first slash only.

  The shipped model catalog lists Doubleword's realtime models with their
  realtime prices. The weekly model-registry sync keeps that list current.

  @unit
  Scenario: A Doubleword credential reaches the gateway with its API key
    Given a Doubleword model provider saved with an API key
    When the gateway configuration is built for it
    Then the provider slot carries that API key

  @unit
  Scenario: The gateway sends Doubleword traffic to Doubleword's public endpoint
    Given a Doubleword credential with an API key and no base URL
    When the gateway dispatches a call with it
    Then the call goes through the OpenAI-compatible adapter
    And it reaches https://api.doubleword.ai

  @unit
  Scenario: A configured base URL still wins over the public endpoint
    Given a Doubleword credential whose base URL names another region
    When the gateway dispatches a call with it
    Then the call reaches the configured endpoint

  @unit
  Scenario: A Doubleword model id keeps its own vendor slash
    When a caller asks for "doubleword/deepseek-ai/DeepSeek-V4.1-Flash-1017"
    Then the provider is Doubleword
    And the model sent to Doubleword is "deepseek-ai/DeepSeek-V4.1-Flash-1017"

  @unit
  Scenario: Playground and workflow calls route to Doubleword
    Given the app sends a Doubleword model with its API key to the NLP engine
    When the engine builds the credential
    Then the credential is a Doubleword credential carrying that key

  @unit
  Scenario: The gateway knows which models a Doubleword key serves
    Given a virtual key holding a Doubleword credential
    When the gateway configuration is built
    Then the Doubleword slot declares the catalog's Doubleword models by their own ids

  @unit
  Scenario: A Doubleword call is priced from the catalog
    When a span for "doubleword/deepseek-ai/DeepSeek-V4.1-Flash-1017" reports its token usage
    Then its cost uses Doubleword's realtime price for that model

  @unit
  Scenario: A provider account with no credit left is named in the playground
    Given a Doubleword account with no credit
    When a prompt playground call to a Doubleword model is refused with HTTP 402
    Then the playground says the account has no credit or budget left
    And it points at both the provider's billing and the gateway budget

  @unit
  Scenario: The catalog sync prices a Doubleword model from its realtime tariff
    Given Doubleword lists a model with a batch tariff and a realtime tariff
    When the model-registry sync maps it
    Then the catalog entry is "doubleword/<alias>" with the realtime price
    And a model with no active realtime tariff is left out

  @unit
  Scenario: The catalog id is the alias the inference API takes, not the model label
    Given Doubleword lists a model named "DeepSeek V4.1 Flash 1017" with the alias "deepseek-ai/DeepSeek-V4.1-Flash-1017"
    When the model-registry sync maps it
    Then the catalog entry is "doubleword/deepseek-ai/DeepSeek-V4.1-Flash-1017"

  @unit
  Scenario: A model Doubleword retired is not offered while its list still carries it
    Given Doubleword's deprecations page retires Kimi K3 on 21 December 2026
    And Doubleword's model list still names it, so the sync keeps it in the catalog
    When the Doubleword model options are built after that day
    Then Kimi K3 is not offered for Doubleword and its replacement is
    And its price is still in the catalog
    And a saved use of it says Doubleword shut it down and to pick a different model
    And Kimi K3 is still offered from the other providers that serve it

  @unit
  Scenario: The catalog sync keeps the price of a model Doubleword retired
    Given the catalog lists Kimi K3 for Doubleword, which has a shutdown date
    When the sync reads a model list that no longer names Kimi K3
    Then its entry already in the catalog is kept, so old traces keep their price

  @unit
  Scenario: The catalog sync keeps the Doubleword models when it cannot read the list
    Given the catalog already lists Doubleword models
    When the sync runs without a Doubleword platform key or the request fails
    Then the Doubleword entries already in the catalog are kept

  @unit
  Scenario: The catalog sync keeps the Doubleword models when the list has no priced model
    Given the catalog already lists Doubleword models
    When the sync reads a model list where no model has a realtime price
    Then the Doubleword entries already in the catalog are kept

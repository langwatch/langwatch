Feature: Mistral model provider

  A project adds Mistral with an API key and calls its models through a
  virtual key as "mistral/<model>", for example "mistral/mistral-5-nano".

  The AI gateway sends Mistral calls to Mistral's EU endpoint,
  https://api.eu.mistral.ai, so processing stays in the EU. A base URL saved
  on the provider replaces that endpoint, the same way it does for OpenAI and
  Anthropic.

  The model catalog prices Mistral 5 Nano and Mistral 5 Flash at the EU
  endpoint rate, which is Mistral's list price plus 10 percent.

  @unit
  Scenario: A Mistral credential reaches the gateway with its API key
    Given a Mistral model provider saved with an API key
    When the gateway configuration is built for it
    Then the provider slot carries that API key and no base URL

  @unit
  Scenario: A saved Mistral base URL reaches the gateway
    Given a Mistral model provider saved with an API key and a base URL
    When the gateway configuration is built for it
    Then the provider slot carries that base URL

  @unit
  Scenario: The gateway knows which models a Mistral key serves
    Given a virtual key holding a Mistral credential
    When the gateway configuration is built
    Then the Mistral slot declares the catalog's Mistral models by their bare ids

  @unit
  Scenario: A mistral/ model spelling routes to the Mistral provider
    When a caller asks for "mistral/mistral-5-nano"
    Then the provider is Mistral
    And the model sent to Mistral is "mistral-5-nano"

  @unit
  Scenario: A Mistral credential without a base URL dials the EU endpoint
    Given a Mistral credential with an API key and no base URL
    When the gateway dispatches a call with it
    Then the call goes to api.eu.mistral.ai and never to api.mistral.ai

  @unit
  Scenario: A Mistral credential with a base URL reaches that host instead
    Given a Mistral credential whose base URL names a local server
    When the gateway dispatches a chat call with it
    Then the call reaches that server's /v1/chat/completions with the API key as a bearer token

  @unit
  Scenario: The credential check asks the models route the gateway will call
    Given a Mistral credential whose base URL is "https://mistral-proxy.internal"
    When the credential is checked
    Then the check asks "https://mistral-proxy.internal/v1/models"
    And a credential without a base URL is checked at "https://api.eu.mistral.ai/v1/models"

  @unit
  Scenario: A Mistral 5 call is priced at the EU endpoint rate
    When a span for "mistral/mistral-5-nano" or "mistral/mistral-5-flash" reports its token usage
    Then its cost uses Mistral's list price plus 10 percent

  @unit
  Scenario: A streamed Mistral reply keeps its first words
    Given Mistral streams a reply whose first chunks carry the content as a list of thinking and text parts
    When the gateway streams a chat completion from it
    Then the caller receives every word of the reply, the first ones included
    And the thinking text arrives as reasoning, not as reply content

  @unit
  Scenario: The app lists the catalogue's Mistral models for the Mistral provider
    Given an enabled Mistral provider with no custom models
    When a user opens a chat model picker
    Then Mistral 5 Nano and Mistral 5 Flash are listed

  @unit
  Scenario: The Mistral provider's available models include its embedding models
    Given an enabled Mistral provider with no custom models
    When a user opens its list of available models
    Then the catalogue's Mistral chat and embedding models are shown

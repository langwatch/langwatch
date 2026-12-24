Feature: OpenRouter runs prompts with the project's own key

  A project can add OpenRouter as a model provider with an API key and pick
  OpenRouter models ("openrouter/<vendor>/<model>") in the prompt playground,
  workflows and evaluations. OpenRouter speaks the OpenAI API at
  https://openrouter.ai/api/v1, so the engine sends these calls the way the
  gateway already sends an OpenRouter credential: as an OpenAI-compatible
  endpoint at that address, with the project's key.

  @unit
  Scenario: A prompt run for an OpenRouter project reaches OpenRouter with the project's key
    Given a project whose model provider is OpenRouter, saved with an API key
    When a prompt runs on "openrouter/anthropic/claude-haiku-4.5"
    Then OpenRouter's chat completions endpoint is called with that key
    And the model sent to OpenRouter is "anthropic/claude-haiku-4.5"
    And the run returns OpenRouter's reply

  @unit
  Scenario: The engine sends OpenRouter calls to OpenRouter's public endpoint
    Given an OpenRouter credential with an API key and no base URL
    When the engine builds the credential for a run
    Then it is an OpenAI-compatible credential at https://openrouter.ai/api/v1

  @unit
  Scenario: A configured base URL still wins over OpenRouter's public endpoint
    Given an OpenRouter credential whose base URL names another host
    When the engine builds the credential for a run
    Then it is an OpenAI-compatible credential at the configured host

  @unit
  Scenario: Playground calls through the engine's proxy route to OpenRouter
    Given the app sends an OpenRouter model with its API key to the engine's proxy
    When the engine builds the credential
    Then it is an OpenAI-compatible credential at https://openrouter.ai/api/v1 carrying that key
    And the model sent to OpenRouter keeps its vendor slash

  @unit
  Scenario: An OpenRouter account's own refusal is named in the playground
    Given an OpenRouter account that only allows its own provider keys
    When a prompt run is refused by OpenRouter with that reason
    Then the error names OpenRouter and carries OpenRouter's own reason

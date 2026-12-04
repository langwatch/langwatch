Feature: Model Provider CLI Commands
  As a developer configuring LLM providers
  I want to manage model providers via CLI
  So that I can set up API keys and defaults without using the UI

  Background:
    Given I have a valid LANGWATCH_API_KEY configured

  Scenario: List model providers
    When I run "langwatch model-provider list"
    Then I see a table of providers with name, enabled status, and whether keys are configured

  Scenario: List model providers as JSON
    When I run "langwatch model-provider list -f json"
    Then I see raw JSON with provider configuration details

  Scenario: Configure a model provider
    When I run "langwatch model-provider set openai --enabled true --api-key sk-test123"
    Then the OpenAI provider is configured and I see confirmation

  Scenario: Set a default model for a provider
    When I run "langwatch model-provider set openai --default-model gpt-4o"
    Then the default model is updated and I see confirmation

  Scenario: Run model-provider command without API key
    Given LANGWATCH_API_KEY is not set
    When I run "langwatch model-provider list"
    Then I see an error prompting me to configure my API key

  Scenario: Save an organization-level provider from environment variables
    Given AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION_NAME are set in the environment
    When I run "langwatch model-provider set bedrock --scope organization --custom-keys-from-env AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_REGION_NAME"
    Then the organization's bedrock provider stores those three values
    And no credential value appears in the command line or the output

  Scenario: Read provider keys from standard input
    When I pipe KEY=value lines into "langwatch model-provider set bedrock --scope organization --custom-keys-stdin"
    Then each KEY=value line is stored as one credential field

  Scenario: Fields left out keep their stored values
    Given the organization's bedrock provider already stores a key pair and a region
    When I run "langwatch model-provider set bedrock --scope organization --custom-key AWS_REGION_NAME=eu-central-1"
    Then the region changes
    And the stored key pair is kept

  Scenario: A malformed custom key is refused before anything is sent
    When I run "langwatch model-provider set bedrock --custom-key AWS_REGION_NAME"
    Then I see an error saying custom keys take the form NAME=VALUE
    And no request is made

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

  @unit
  Scenario: List shows when each provider was last saved
    Given the project's openai provider was last saved on 2026-12-04 at 17:18 UTC
    When I run "langwatch model-provider list"
    Then the openai row shows "2026-12-04 17:18 UTC" in the Updated column
    And "langwatch model-provider list -f json" carries updatedAt as an ISO 8601 string

  @unit
  Scenario: A provider that was never saved shows no update time
    Given the project runs on a registry default provider with no stored row
    When I run "langwatch model-provider list"
    Then its Updated column shows "—"
    And its JSON entry carries no updatedAt

  @unit
  Scenario: List the organization's own providers
    When I run "langwatch model-provider list --scope organization"
    Then I see the organization-level rows with their name and when each was last saved

  @unit
  Scenario: An unknown list scope is refused before anything is sent
    When I run "langwatch model-provider list --scope team"
    Then I see an error saying the scope must be project or organization
    And no request is made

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

  @unit
  Scenario: Save an organization-level provider from environment variables
    Given AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION_NAME are set in the environment
    When I run "langwatch model-provider set bedrock --scope organization --custom-keys-from-env AWS_ACCESS_KEY_ID,AWS_SECRET_ACCESS_KEY,AWS_REGION_NAME"
    Then the organization's bedrock provider stores those three values
    And no credential value appears in the command line or the output

  @unit
  Scenario: Read provider keys from standard input
    When I pipe KEY=value lines into "langwatch model-provider set bedrock --scope organization --custom-keys-stdin"
    Then each KEY=value line is stored as one credential field

  @unit
  Scenario: Fields left out keep their stored values
    Given the organization's bedrock provider already stores a key pair and a region
    When I run "langwatch model-provider set bedrock --scope organization --custom-key AWS_REGION_NAME=eu-central-1"
    Then the region changes
    And the stored key pair is kept

  @unit
  Scenario: Add a second organization-level row of the same provider
    Given the organization already has an azure provider
    And AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT are set in the environment
    When I run "langwatch model-provider create azure --name 'Azure OpenAI EU' --scope organization --custom-keys-from-env AZURE_OPENAI_API_KEY,AZURE_OPENAI_ENDPOINT"
    Then a new row is created and its id is in the output
    And the existing row is neither read nor written
    And no credential value appears in the output

  @unit
  Scenario: Add a provider for one team or project
    When I run "langwatch model-provider create openai --scope project --scope-id project_1 --custom-keys-stdin"
    Then the new row is created for that project only

  @unit
  Scenario: A create scope that does not say where the row goes is refused before anything is sent
    When I run "langwatch model-provider create openai --scope team" without a scope id
    Then I see an error saying a team or project scope needs --scope-id
    And no request is made

  @unit
  Scenario: A malformed custom key is refused before anything is sent
    When I run "langwatch model-provider set bedrock --custom-key AWS_REGION_NAME"
    Then I see an error saying custom keys take the form NAME=VALUE
    And no request is made

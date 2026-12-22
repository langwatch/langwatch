Feature: Azure Safety model provider
  As a user who wants to run Azure Content Safety, Prompt Injection, or Jailbreak evaluators
  I want to configure my own Azure Content Safety subscription
  So that safety evaluations run against my Azure account and I'm billed directly by Microsoft

  # Registry-level pieces are bound to `registry.azure-safety.unit.test.ts`.
  # Remaining @unimplemented scenarios describe the model provider drawer
  # UI for azure_safety (form fields, save flow, masking, disable toggle).
  # Need a JSDOM render of `ModelProviderForm` driven with provider="azure_safety".
  # Aspirational pending the form harness.

  Background:
    Given I am logged in
    And I have access to a project
    And I have "project:manage" permission

  @integration
  Scenario: Azure Safety appears in the Add Model Provider list
    When I open the model providers settings page
    And I click "Add Model Provider"
    Then I see "Azure Safety" in the provider list
    And "Azure Safety" is described as "Azure Content Safety for content moderation, prompt injection, and jailbreak detection"

  @integration @unimplemented
  Scenario: Configure Azure Safety saves endpoint and subscription key
    Given I open the model provider configuration drawer for "azure_safety"
    When I enter "https://my-account.cognitiveservices.azure.com/" in the "AZURE_CONTENT_SAFETY_ENDPOINT" field
    And I enter "my-subscription-key" in the "AZURE_CONTENT_SAFETY_KEY" field
    And I click "Save"
    Then the Azure Safety provider is saved for the project
    And the drawer closes

  @integration
  Scenario: Azure Safety form only shows credentials and extra headers
    When I open the model provider configuration drawer for "azure_safety"
    Then I see the following fields:
      | field                            | type         |
      | AZURE_CONTENT_SAFETY_ENDPOINT    | text input   |
      | AZURE_CONTENT_SAFETY_KEY         | password     |
    And I see an "Extra Headers" section
    And I do not see a "Custom Models" section
    And I do not see a "Default Model" section
    And I do not see a "Use API Gateway" toggle

  @integration
  Scenario: Azure Safety validates endpoint is a URL
    Given I open the model provider configuration drawer for "azure_safety"
    When I enter "not-a-url" in the "AZURE_CONTENT_SAFETY_ENDPOINT" field
    And I enter "key" in the "AZURE_CONTENT_SAFETY_KEY" field
    And I click "Save"
    Then I see a validation error for "AZURE_CONTENT_SAFETY_ENDPOINT"
    And the provider is not saved

  @integration
  Scenario: Azure Safety validates subscription key is non-empty
    Given I open the model provider configuration drawer for "azure_safety"
    When I enter "https://my-account.cognitiveservices.azure.com/" in the "AZURE_CONTENT_SAFETY_ENDPOINT" field
    And I leave the "AZURE_CONTENT_SAFETY_KEY" field empty
    And I click "Save"
    Then I see a validation error for "AZURE_CONTENT_SAFETY_KEY"
    And the provider is not saved

  @integration @unimplemented
  Scenario: Subscription key is masked when editing existing Azure Safety provider
    Given I have "azure_safety" provider configured with key "real-subscription-key"
    When I open the model provider configuration drawer for "azure_safety"
    Then the "AZURE_CONTENT_SAFETY_KEY" field shows "HAS_KEY••••••••••••••••••••••••"
    And the actual subscription key value is not displayed

  # The provider-wide rule is in provider-configuration.feature ("Stored secrets").
  @integration
  Scenario: Moving the Azure Safety endpoint asks for the subscription key again
    Given I have "azure_safety" provider configured with key "real-subscription-key"
    When a save changes the endpoint to "https://new-account.cognitiveservices.azure.com/"
    And does not type the subscription key again
    Then the save is refused with "model_provider_key_required_for_new_endpoint"
    And the stored subscription key and endpoint are unchanged
    When the save types the subscription key again
    Then the endpoint is updated and the typed key is stored

  @integration @unimplemented
  Scenario: Disable Azure Safety provider
    Given I have "azure_safety" provider enabled with valid credentials
    When I open the model provider configuration drawer for "azure_safety"
    And I toggle the provider to disabled
    And I click "Save"
    Then the Azure Safety provider is disabled for the project
    And the stored credentials are preserved

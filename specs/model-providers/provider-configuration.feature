Feature: Model Provider Configuration
  As a user configuring a model provider
  I want to set up API keys, models, and provider-specific settings
  So that I can use the provider for LangWatch operations

  # The JSDOM render harness this file kept asking for now exists:
  # `modules/model-provider/browser/src/ui/sections/__tests__/
  # edit-model-provider-drawer.integration.test.tsx`, written when the drawer was
  # recovered from `platform/app` (deleted in `cc91631cd8`, which is why a
  # customer could not add or edit a credential at all). It covers the headline
  # path: the drawer opens on the provider the address names, the typed key is
  # probed, and it reaches `modelProvider.update` as typed. What is still
  # @unimplemented below is the rest of the drawer's surface: the Azure gateway
  # toggle, the Custom Models section and the extra-headers subform. What a save
  # stores is the one rule under "Stored secrets" below.

  Background:
    Given I am logged in
    And I have access to a project
    And I have "project:manage" permission

  @integration
  Scenario: OpenAI provider form fields
    When I open the model provider configuration drawer for "openai"
    Then I see the following fields:
      | field           | type           |
      | OPENAI_API_KEY  | concealed text |
      | OPENAI_BASE_URL | text input     |
    And each field says where its value comes from
    And I see a "Save" button
    # The field keeps the environment variable's own name rather than prose:
    # it is what the provider's dashboard and the deployment's configuration
    # both call it, so the hint underneath is what carries the explanation.

  @visual
  Scenario: Azure provider form fields
    When I open the model provider configuration drawer for "azure"
    Then I see a "Use API Gateway" toggle
    And I see an "Extra Headers" section
    And I see a "Custom Models" section
    And I see a "Save" button

  @visual
  Scenario: Azure API Gateway toggle changes visible fields
    When I open the model provider configuration drawer for "azure"
    Then I see a "Use API Gateway" toggle
    And toggling it changes which credential fields are displayed

  @visual
  Scenario: Extra headers section for Azure/Custom providers
    When I open the model provider configuration drawer for "azure"
    Then I see an "Extra Headers" section
    And the section allows adding key-value pairs

  @visual
  Scenario: No extra headers section for standard providers
    When I open the model provider configuration drawer for "openai"
    Then I do not see an "Extra Headers" section

  @integration
  Scenario: Configure API keys with manual input
    Given I open the model provider configuration drawer for "openai"
    When I enter "sk-test123" in the "OPENAI_API_KEY" field
    And I click "Save"
    Then the API key is validated
    And the provider is saved with the API key
    And the drawer closes

  @integration
  Scenario: API key masking when editing existing provider
    Given I have "openai" provider configured with API key "sk-actual123"
    When I open the model provider configuration drawer for "openai"
    Then the "OPENAI_API_KEY" field shows "HAS_KEY••••••••••••••••••••••••"
    And the actual API key value is not displayed

  @unit
  Scenario: Plaintext API keys never reach the browser through any provider query
    Given I have "openai" provider configured with API key "sk-actual123"
    And I have "project:update" permission
    When the app fetches the project's model providers from any page
    Then the API key is masked in the response
    And the plaintext API key does not appear anywhere in the response
    And non-secret values like the base URL remain visible

  @integration
  Scenario: Saving a provider answers with its credentials masked
    Given I save an "azure" provider with an API key, an endpoint and an extra header
    When the save answers with the stored provider
    Then the API key and the header value are masked in the answer
    And the plaintext API key does not appear anywhere in the answer
    And the endpoint remains visible

  @unit
  Scenario: A user without project view permission cannot list a project's providers
    Given a project has "openai" provider configured with an API key
    And I have no permissions on that project
    When I request that project's model providers
    Then the request is rejected as unauthorized

  @unit
  Scenario: Access to a sibling project does not grant access to this project's providers
    Given a project has "openai" provider configured with an API key
    And I am an admin of a different project in the same organization
    When I request that project's model providers
    Then the request is rejected as unauthorized

  @unit
  Scenario: Admin rights in another organization grant nothing across the tenancy boundary
    Given a project has "openai" provider configured with an API key
    And I am an admin of a different organization
    When I request that project's model providers
    Then the request is rejected as unauthorized

  # Opening a provider and changing nothing is not an edit, whatever it holds.
  @integration
  Scenario: A stored extra header does not make the form dirty on open
    Given I have "azure" provider configured with an extra header
    When I open the model provider configuration drawer for "azure"
    And I change nothing
    Then the Save button is disabled

  # A header the drawer never received would be dropped by the next save.
  @unit
  Scenario: The drawer shows a stored header so a save can keep it
    Given I have "azure" provider configured with an extra header "x-acme"
    When the app lists the providers the drawer edits
    Then each provider carries its extra header names with masked values
    And the plaintext header value does not appear in the response

  # A provider whose credentials can no longer be read shows the same empty
  # fields as one that never had any. They can still come back, so a save that
  # states keys without a new secret is refused rather than writing over them.
  @integration
  Scenario: A provider with unusable credentials refuses a save that brings no replacement
    Given I have a provider whose stored credentials can no longer be used
    When a save carries no new credential for the provider
    Then the save is rejected with an error the customer can act on
    And the stored credentials are unchanged

  # Stored secrets: one rule for every provider and every secret field, extra
  # header values included, owned by one function on the server
  # (modules/model-provider/process/src/rules/provider-secrets.rules.ts).
  # The browser never sends a stored secret back, masked or not. The server
  # keeps every stored secret it was not given a new value for. Removing one is
  # its own action. A secret only goes to the endpoint it was saved with.

  @integration
  Scenario: The drawer never sends a stored secret back
    Given I have "azure" provider configured with an API key, an endpoint and an extra header
    When I open its drawer and add a header, rename the header, change the endpoint, type a key or rename the provider
    And I click "Save"
    Then the request carries no stored secret, masked or not

  @integration
  Scenario: Saving with nothing typed keeps every stored secret
    Given I have a provider configured with an API key and an extra header
    When I save it without typing a key or a header value
    Then the save sends no secret and names each stored header it keeps
    And the stored API key and header value are kept

  @integration
  Scenario: An emptied secret field keeps the stored secret
    Given I have "openai" provider configured with API key "sk-actual123"
    When I empty the API key field
    Then Save stays disabled, since nothing changed
    And the field says the stored value is kept

  @integration
  Scenario: A typed secret replaces the stored one
    Given I have a provider configured with an API key and an extra header
    When I type a new API key and a new header value and save
    Then the new key and header value are stored

  @integration
  Scenario: Removing a stored secret is an explicit action
    Given I have "azure" provider configured with an API key and an endpoint
    When I click "Remove stored value" on the API key field
    Then Save is enabled
    And the save names the API key in clearedSecrets
    And the stored API key is gone afterwards while the endpoint stays

  @integration
  Scenario: A renamed header keeps its stored value
    Given I have "azure" provider configured with an extra header "x-acme"
    When I rename the header to "x-renamed" without typing its value
    Then the save names "x-acme" as the stored header to keep the value from
    And "x-renamed" is stored with the value "x-acme" had

  @integration
  Scenario: A header sent without a value must name a stored header
    Given I have a provider configured with an extra header "x-acme"
    When a save sends a header "x-other" with no value and no stored header to keep one from
    Then the save is refused with "model_provider_header_value_required"
    And the stored headers are unchanged

  @integration
  Scenario: Moving the endpoint keeps no stored secret that was not typed again
    Given I have "azure" provider configured with an API key, endpoint A and an extra header
    When I change only the endpoint to B and save without typing the key or the header value
    Then the save is refused with "model_provider_key_required_for_new_endpoint"
    And the error shows beside the credential fields
    And the stored API key, endpoint A and the header value are unchanged
    When I type the key and the header value again, or remove them, and save
    Then the provider is stored with endpoint B and only what I typed

  @integration
  Scenario: Changing a Vertex AI location or project asks for the key again
    Given I have "vertex_ai" provider configured with a key, project "acme" and location "europe-west4"
    When a save changes the location or the project and does not carry the key
    Then the save is refused with "model_provider_key_required_for_new_endpoint"
    And the stored provider is unchanged

  @integration
  Scenario: A save that leaves the credential fields as they were keeps the key
    Given I have a "vertex_ai" provider configured
    When I rename it or change its models in the drawer, or save it over the API without the key
    Then no key is asked for
    And the stored key, location and project stay as they were

  @integration
  Scenario: A typed Vertex AI key has to be a service account key
    When I type a "vertex_ai" key that is not a service account key, and save
    Then the drawer asks for the service account key JSON and nothing is stored
    And a save over the API is refused the same way, also when it sends the mask for a new provider

  @unit @integration
  Scenario: A Vertex AI location or project has Google Cloud's format
    When a save carries a Vertex AI location or project with a space, a slash or another character Google does not use
    Then the save is refused naming the field and nothing is stored
    But every location Google offers, "global", "us" and "eu" are accepted

  @unit
  Scenario: The format of a stored Vertex AI location and project is checked when the provider runs
    Given a stored "vertex_ai" provider whose location or project does not have Google Cloud's format
    When a model call, an evaluation or a scenario runs with it
    Then the run is refused as an invalid provider

  @integration
  Scenario: Switching Azure to its API gateway removes the direct key and endpoint
    Given I have "azure" provider configured with an API key and an endpoint
    When I switch the provider to its API gateway and save
    Then the save names the direct API key in clearedSecrets
    And the direct endpoint gives way to the gateway address
    And a switch that does not remove the direct key is refused instead

  @integration
  Scenario: A save from the previous release's drawer keeps every masked secret
    Given I have a provider configured with an API key and an extra header
    When a save sends the key and the header value as "HAS_KEY••••••••••••••••••••••••"
    Then the masked values count as not given
    And the stored API key and header value are kept

  @integration
  Scenario: Every provider keeps its secrets through every save shape
    Given a stored provider of each kind in the registry, with a stored secret and an extra header
    When a save types, leaves out, masks or removes the secret
    And keeps or moves the endpoint
    And leaves, masks, retypes, adds, renames or removes the header
    And the provider is then reopened and saved again
    Then the stored row holds exactly what the rule above says, or the save is refused and nothing changes

  # A save that sends keys states every public field, so leaving the endpoint
  # out moves it, and a stored key that was not typed again cannot follow.
  @integration
  Scenario: A payload that leaves the endpoint out is refused instead of dropping the key
    Given I have "azure" provider configured with an API key and an endpoint
    When a save carries no credential for the provider
    Then the save is refused with "model_provider_key_required_for_new_endpoint"
    And the stored API key and endpoint are preserved

  @integration @unimplemented
  Scenario: Configure API keys from environment variables
    Given I have "openai" provider enabled via environment variable "OPENAI_API_KEY"
    And the provider has no stored customKeys
    When I open the model provider configuration drawer for "openai"
    Then the "OPENAI_API_KEY" field shows "HAS_KEY••••••••••••••••••••••••"
    And the field indicates the key comes from environment variables

  @integration @unimplemented
  Scenario: Add custom model through dialog
    Given I open the model provider configuration drawer for "openai"
    When I click the "+ Add" button in the Custom Models section
    And I select "Add model"
    And I fill in "Model ID" with "gpt-5-custom"
    And I fill in "Display Name" with "GPT-5 Custom"
    And I confirm the dialog
    And I click "Save"
    Then "gpt-5-custom" is added to the provider's custom models
    And the model appears as "openai/gpt-5-custom" in model selectors

  @integration @unimplemented
  Scenario: Configure extra headers for Azure provider
    Given I open the model provider configuration drawer for "azure"
    When I add an extra header with key "api-key" and value "test-value"
    And I click "Save"
    Then the extra header is saved
    And the header is included in API requests

  @integration @unimplemented
  Scenario: Configure extra headers for Custom provider
    Given I open the model provider configuration drawer for "custom"
    When I add an extra header with key "X-Custom-Header" and value "custom-value"
    And I click "Save"
    Then the extra header is saved

  @integration @unimplemented
  Scenario: Toggle API Gateway for Azure provider
    Given I open the model provider configuration drawer for "azure"
    When I toggle "Use API Gateway" to enabled
    Then I see "AZURE_API_GATEWAY_BASE_URL" field
    And I see "AZURE_API_GATEWAY_VERSION" field
    And I do not see "AZURE_OPENAI_API_KEY" field
    And I do not see "AZURE_OPENAI_ENDPOINT" field

  @integration @unimplemented
  Scenario: Toggle API Gateway off for Azure provider
    Given I have Azure provider configured with API Gateway enabled
    When I open the model provider configuration drawer for "azure"
    And I toggle "Use API Gateway" to disabled
    Then I see "AZURE_OPENAI_API_KEY" field
    And I see "AZURE_OPENAI_ENDPOINT" field
    And I do not see "AZURE_API_GATEWAY_BASE_URL" field

  @integration @unimplemented
  Scenario: Configure base URL for provider
    Given I open the model provider configuration drawer for "openai"
    When I enter "https://custom.openai.com/v1" in the "OPENAI_BASE_URL" field
    And I click "Save"
    Then the base URL is saved
    And API requests use the custom base URL

  @integration @unimplemented
  Scenario: Add custom embeddings model through dialog
    Given I open the model provider configuration drawer for "openai"
    When I click the "+ Add" button in the Custom Models section
    And I select "Add embeddings model"
    And I fill in "Model ID" with "text-embedding-custom"
    And I fill in "Display Name" with "Text Embedding Custom"
    And I confirm the dialog
    And I click "Save"
    Then "text-embedding-custom" is added to the provider's custom embeddings models
    And the model appears as "openai/text-embedding-custom" in embedding model selectors

  @integration @unimplemented
  Scenario: Show field validation errors for invalid input
    Given I open the model provider configuration drawer for "openai"
    When I leave the required "OPENAI_API_KEY" field empty
    And I click "Save"
    Then I see a validation error for "OPENAI_API_KEY"
    And the provider is not saved

  @integration @unimplemented
  Scenario: Clear validation errors when user starts typing
    Given I open the model provider configuration drawer for "openai"
    And I see a validation error for "OPENAI_API_KEY"
    When I start typing in the "OPENAI_API_KEY" field
    Then the validation error is cleared

  # A provider that reaches a self-hosted endpoint needs no API key: the
  # endpoint decides. The drawer asks for exactly what the provider needs,
  # so nobody has to invent a value to get past a required field, and no
  # invented value travels to their server.

  @integration
  Scenario Outline: The API key stops being required once a base URL is entered
    Given I open the model provider configuration drawer for "<provider>"
    Then the API key field is marked required
    When I enter "https://llm.acme.internal/v1" in the base URL field
    Then the API key field is not marked required
    And it is marked required again when I clear the base URL

    Examples:
      | provider  |
      | openai    |
      | anthropic |

  @integration
  Scenario Outline: A self-hosted endpoint is saved with no API key at all
    Given I open the model provider configuration drawer for "<provider>"
    When I enter "https://llm.acme.internal/v1" in the base URL field
    And I leave the API key field empty
    And I click "Save"
    Then the provider is saved
    And no API key is saved, so nothing is sent to my endpoint as a credential

    Examples:
      | provider  |
      | openai    |
      | anthropic |

  @integration
  Scenario Outline: Saving with neither an API key nor a base URL says what to enter
    Given I open the model provider configuration drawer for "<provider>"
    When I leave both credential fields empty
    And I click "Save"
    Then I see "Add an API key, or a base URL if your endpoint does not need one." next to the API key field
    And the provider is not saved

    Examples:
      | provider  |
      | openai    |
      | anthropic |

  @integration
  Scenario: A provider with a single credential keeps its required marker
    Given I open the model provider configuration drawer for "gemini"
    Then the "GEMINI_API_KEY" field is marked required
    And no base URL field is offered

  # A stored base URL belongs to the customer like any other field: the
  # drawer shows it as saved, and removing it is an ordinary edit. This
  # pins a failure mode where emptying the field did not count as a change,
  # so Save stayed disabled and the endpoint could never be taken off.
  # Its sibling failure, an edit next to a stored key deleting that key, is
  # pinned by "Saving with nothing typed keeps every stored secret" above.

  @integration
  Scenario Outline: Removing the base URL is a change that can be saved
    Given I have "<provider>" configured with a saved API key and base URL "https://llm.acme.internal/v1"
    When I open its model provider configuration drawer
    Then the base URL field shows the stored value
    When I clear the base URL field
    Then I can save the removal
    And the saved API key is still on file afterwards

    Examples:
      | provider  |
      | openai    |
      | anthropic |

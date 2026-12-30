Feature: Platform MCP tools for evaluators and model providers
  As an AI agent using the LangWatch MCP server
  I want to manage evaluators and model providers on the platform
  So that I can set up LLM-as-judge evaluators and configure the API keys needed to run them

  # Parity status: 4 of 13 scenarios bound to existing tests.
  # The remaining are tracked under #3458:
  #   - 9 NO_TEST: behavior shipped + correct, no integration test yet exists
  # NO_TEST gaps:
  #   - "List all evaluators for a project"
  #   - "Get evaluator details by ID or slug"
  #   - "Create a built-in evaluator"
  #   - "Update an existing evaluator"
  #   - "Discover evaluator types overview"
  #   - "Discover specific evaluator type details"
  #   - "List all model providers for a project"
  #   - "Set or update a model provider"
  #   - "Update model provider without changing keys"

  Background:
    Given the MCP server is connected with a valid LangWatch API key

  # --- Evaluator Tools ---

  @integration @unimplemented
  Scenario: List all evaluators for a project
    Given the project has evaluators configured
    When I call the platform_list_evaluators tool
    Then I receive a formatted digest of all evaluators
    And each evaluator shows its name, ID, type, and category

  @integration @unimplemented
  Scenario: Get evaluator details by ID or slug
    Given an evaluator exists in the project
    When I call platform_get_evaluator with that ID or slug
    Then I receive the full evaluator details
    And the response includes config, fields, and output fields

  @integration @unimplemented
  Scenario: Create a built-in evaluator
    Given I know the evaluator type from discover_schema
    When I call platform_create_evaluator with name and config
    Then a new evaluator is created on the platform
    And the response includes the generated ID and slug

  @integration @unimplemented
  Scenario: Update an existing evaluator
    Given an evaluator exists on the platform
    When I call platform_update_evaluator with updated name or config
    Then the evaluator is updated
    And the evaluatorType in config cannot be changed after creation

  # --- Evaluator Schema Discovery ---
  # Two-level discovery: list types with one-line descriptions first,
  # full detail only for a specific evaluator type on request.

  @unit @unimplemented
  Scenario: Discover evaluator types overview
    When I call discover_schema with category "evaluators"
    Then I receive a compact list of all evaluator types
    And each entry shows only name, category, and one-line description
    And it instructs the agent to use evaluatorType parameter for full details

  @unit @unimplemented
  Scenario: Discover specific evaluator type details
    When I call discover_schema with category "evaluators" and evaluatorType "langevals/llm_boolean"
    Then I receive the full schema for that evaluator type
    And it includes settings with descriptions and defaults
    And it includes required/optional fields and env vars

  # --- Hono Endpoints for Evaluators (missing: update and archive) ---

  @integration
  Scenario: PUT /api/evaluators/:id updates an evaluator
    Given an evaluator exists with a known ID
    When I send a PUT request with updated name and config
    Then the evaluator is updated in the database
    And the evaluatorType in config is immutable
    And the response matches the apiResponseEvaluatorSchema

  @integration
  Scenario: DELETE /api/evaluators/:id archives an evaluator
    Given an evaluator exists with a known ID
    When I send a DELETE request for that evaluator
    Then the evaluator archivedAt is set
    And subsequent GET requests return 404

  # --- Model Provider Tools ---

  @integration @unimplemented
  Scenario: List all model providers for a project
    When I call platform_list_model_providers
    Then I receive all configured model providers
    And API keys are masked in the response
    And each provider shows its name, enabled status, and which key fields are set

  @integration @unimplemented
  Scenario: Set or update a model provider
    When I call platform_set_model_provider with provider name and API key
    Then the provider is created if it does not exist or updated if it does
    And the provider is enabled
    And the API key value is never returned in any response

  @integration @unimplemented
  Scenario: Update model provider without changing keys
    When I call platform_set_model_provider with only non-key fields
    Then the provider settings are updated
    And existing keys are preserved (omitted fields are not overwritten)

  # --- Hono Endpoints for Model Providers (greenfield) ---

  @integration
  Scenario: GET /api/model-providers lists providers with masked keys
    When I send a GET request to /api/model-providers
    Then I receive all providers for the project
    And all API key values are masked

  # A project API key reaches this endpoint, and customers deploy that key
  # into their own applications and CI. The response therefore reports which
  # credential fields are set, never what they hold.
  @integration
  Scenario: GET /api/model-providers returns no credential value for any provider
    Given a provider stores credentials whose field names are not "API key"
    When I send a GET request to /api/model-providers
    Then every credential field comes back as the masked placeholder
    And no stored credential value appears anywhere in the response
    And the field names still show which credentials are set

  @unit
  Scenario: Credential fields are secret unless the registry declares them public
    Given a provider adds a credential field to its key schema
    When the field is not named in the public credential list
    Then it is classified as a secret
    And every read path masks it
    And a write that omits it keeps the stored value

  @integration
  Scenario: PUT /api/model-providers/:provider upserts provider config
    When I send a PUT request with provider name and customKeys
    Then the provider is created or updated (upsert)
    And the response confirms the provider is enabled
    And API keys are masked in the response
    And omitted fields are not overwritten

  # Organization-level rows (shared by every project in the organization) are
  # written by any API key that holds organization:manage at its organization,
  # so an agent can store a credential from a vault without a person seeing it.
  @unit
  Scenario: An API key lists its organization's own model providers
    Given an API key that holds organization:view at its organization
    When I send a GET request to /api/model-providers/organization
    Then I receive only the organization-level provider rows, each with its id and name
    And all API key values are masked

  @unit
  Scenario: Provider lists say when each stored row was last saved
    Given a stored provider row last saved at 2026-12-04T17:18:09.123Z
    When I send a GET request to /api/model-providers or /api/model-providers/organization
    Then that row carries updatedAt "2026-12-04T17:18:09.123Z"
    And a registry default with no stored row carries no updatedAt

  @unit
  Scenario: An API key saves an organization-level provider's credentials
    Given an API key that holds organization:manage at its organization
    When I send a PUT request to /api/model-providers/organization/bedrock with customKeys
    Then the organization's one bedrock row is updated, or created at the organization when there is none
    And the response masks the API keys
    And the write records the key it came in on

  @unit
  Scenario: A write naming a provider the organization holds twice is refused
    Given the organization holds two organization-level bedrock rows
    When I send a PUT request to /api/model-providers/organization/bedrock without an id
    Then I receive a 409 with code "model_provider_ambiguous" listing both ids
    And nothing is written

  @integration
  Scenario: An API key adds a second row of a provider the organization already holds
    Given an API key that holds organization:manage at its organization
    And the organization already holds one organization-level azure row
    When I send a POST request to /api/model-providers/organization/azure with a name and customKeys
    Then I receive a 201 with the new row's id and name
    And the response masks the API keys
    And the row that was there before keeps its name, credentials and update time

  @integration
  Scenario: An API key adds a row for one team or project of its organization
    Given an API key that holds organization:manage at its organization
    When I send a POST request to /api/model-providers/organization/openai with a project in scopes
    Then the new row belongs to that project and not to the whole organization

  @integration
  Scenario: A create that names an existing row or a default model is refused
    When I send a POST request to /api/model-providers/organization/mistral with an id or a defaultModel
    Then the request is refused as invalid
    And nothing is written

  @integration
  Scenario: An API key cannot add a row at a scope it may not write
    Given an API key that may not write one of the scopes it names
    When I send a POST request to /api/model-providers/organization/openai with that scope
    Then I receive a 403 with code "model_provider_scope_forbidden"
    And nothing is written

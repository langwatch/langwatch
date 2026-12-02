Feature: A LangWatch API key calls LangWatch's own models through the gateway
  As a developer whose app already sends traces with LANGWATCH_API_KEY
  I want to call LangWatch's models with that same key
  So that there is no second key to mint
  And so a key made for something else can never run up paid model calls

  # New: the models:call permission, and the gateway now passes a control-plane
  # permission_denied through instead of renaming every 403 to key_revoked
  # (adapters/controlplane/client.go:110-127). Reused: invalid_api_key, model_not_allowed.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And a project with a LangWatch API key

  @unit
  Scenario: A full-access LangWatch key is accepted for the LangWatch models
    Given the key holds every permission
    When the gateway resolves the key
    Then the key resolves to the project's managed model key
    And the resolved key may call only the LangWatch model operations

  @unit
  Scenario: A restricted key without models:call is refused
    Given the key is restricted to "agentCache:manage" only
    When the gateway resolves the key
    Then the call is refused with code "permission_denied"

  @unit
  Scenario: A restricted key granted models:call is accepted
    Given the key is restricted to "models:call" only
    When the gateway resolves the key
    Then the key resolves to the project's managed model key

  @unit
  Scenario: A legacy project key is refused
    Given the key is a legacy project key
    When the gateway resolves the key
    Then the call is refused with code "permission_denied"

  @unit
  Scenario: A revoked LangWatch key stops calling within a minute
    Given the key resolved earlier to the project's managed model key
    When the LangWatch key is revoked
    Then the next resolve of the key is refused with code "invalid_api_key"
    And the signed key the gateway holds for a LangWatch key expires within 60 seconds

  @unit
  Scenario: Resolving the same key twice reuses one managed model key
    When the gateway resolves the key twice
    Then both resolve to the same managed model key
    And only one managed model key exists for the project

  @unit
  Scenario: Two first resolves of the same key at once make one managed model key
    When the gateway resolves the key twice at the same time for the first time
    Then only one managed model key exists for the project

  @unit
  Scenario: A LangWatch key cannot call a provider model
    Given the key resolved to the project's managed model key
    When the client POSTs /v1/chat/completions with model "openai/gpt-5-mini"
    Then the call is refused with code "model_not_allowed"

  @unit
  Scenario: A call is charged only to the project that owns the key
    Given two projects, each with a LangWatch key
    When the first project's key makes a System One call
    Then the priced fact names the first project and its organization only

  @unit
  Scenario: With the release flag off a LangWatch key reaches no model
    Given the release flag "release_langwatch_models_api" is off for the organization
    When the gateway resolves the key
    Then the call is refused with code "invalid_api_key"

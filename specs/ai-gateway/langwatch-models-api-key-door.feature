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
  Scenario: A key that reaches more than one project is refused by name
    Given the key is bound to a team, an organization or several projects
    When the gateway resolves the key
    Then the key is refused with code "project_required"
    And the refusal does not call the key unknown or revoked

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

  # A new user whose key already sends traces was told the key was invalid. A key that verifies
  # learns only that it is valid, which the collector already answers, so naming the cause leaks
  # nothing more; a key that does not verify still reads as invalid.
  @unit
  Scenario: With the release flag off a valid LangWatch key is told models are not enabled
    Given the release flag "release_langwatch_models_api" is off for the organization
    And the key is bound to one project and holds models:call
    When the gateway resolves the key
    Then the call is refused with status 403 and code "langwatch_models_not_enabled"
    And the message says LangWatch models are not enabled for this organisation and how to get them
    And the error keeps the OpenAI-compatible shape with type, code and message
    And no managed model key is made

  # The flag is read last: a key support could never make work is not sent to support.
  @unit
  Scenario: A key that could never call is refused by its own cause, whatever the flag
    Given the release flag "release_langwatch_models_api" is off for the organization
    And the key is a legacy project key, lacks models:call, or reaches more than one project
    When the gateway resolves the key
    Then it is refused with "permission_denied" or "project_required", as with the flag on
    And the release flag is not read

  @unit
  Scenario: An unknown key is still invalid while the release flag is off
    Given the release flag "release_langwatch_models_api" is off for the organization
    And a key that does not verify
    When the gateway resolves the key
    Then the call is refused with status 401 and code "invalid_api_key"
    And no organisation's flag is read

  @unit
  Scenario: A LangWatch models key reaches only the LangWatch model routes
    Given the key resolved to the project's managed model key
    When the client calls GET /v1/usage, POST /a2a/<agent> or POST /v1/embeddings with the key
    Then each call is refused with code "model_not_allowed"
    And GET /v1/models, POST /v1/systemone, POST /v1/decisions, POST /v1/pii/detect and POST /v1/pii/redact are still answered

  @unit
  Scenario: A LangWatch models key carries no provider keys or agent targets
    When the gateway config for the project's managed model key is built
    Then it holds the hosted models and no provider credentials or agent targets of the project

  @unit
  Scenario: A key that stays in use keeps working past the first minute
    Given the key resolved earlier to the project's managed model key
    When the client calls once, waits more than 60 seconds, and calls again
    Then both calls are answered

  @unit
  Scenario: Taking models:call away stops the key within a minute
    Given the key resolved earlier to the project's managed model key
    When models:call is taken away from the key
    Then the gateway refuses the key with code "permission_denied" within 60 seconds

  @unit
  Scenario: A revoked managed model key heals while the LangWatch key is valid
    Given the project's managed model key was revoked
    When a valid LangWatch key holding models:call resolves
    Then the managed model key is active again and the key resolves

  # A suspension revokes the person's API keys (specs for the api-key module); this is the door's half.
  @unit
  Scenario: A LangWatch key a suspension revoked reaches no model
    Given the key was revoked by its owner's or organization's suspension
    When the gateway resolves the key
    Then the call is refused and the managed model key stays as it is

  @unit
  Scenario: A LangWatch key past its minute is refused while the control plane cannot answer
    Given the key's signed token is past its 60 seconds
    And the control plane cannot be reached to resolve it again
    When the client calls
    Then the call is refused, never served from the old token

  @unit
  Scenario: The project's gateway budgets stop LangWatch models calls
    Given a blocking gateway budget on the project
    When the gateway receives the managed model key's config
    Then the config carries that budget, so a spent budget refuses the call

  @unit
  Scenario: Making a project's managed model key is in the audit log
    When a LangWatch key resolves for a project for the first time
    Then the audit log records the managed model key's creation

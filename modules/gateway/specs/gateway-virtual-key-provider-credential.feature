Feature: A virtual key carries its own provider credential
  A product built on the gateway runs each of its customers through one virtual key in the
  product's own project, and a customer may bring their own provider key. The credential lives on
  the virtual key itself, sealed with the deployment's credentials cipher and write-only on every
  surface. A key with its own credential routes only to it, and no other key ever reaches it.

  @integration
  Scenario: Creating a key with its own credential never returns the secret
    Given an API key that may create virtual keys
    When it creates a virtual key with an Anthropic credential
    Then the answer shows the credential's kind and models
    And no answer of the create, the get or the list carries the secret
    And the audit trail of the create carries no secret

  @integration
  Scenario: A key with its own credential routes only to it
    Given a project with its own OpenAI model provider
    And a virtual key in that project with its own Anthropic credential
    When the gateway asks for the key's configuration
    Then the only provider in it is the key's own credential with its secret
    And the project's provider is not in it

  @integration
  Scenario: A key's own credential is addressed by its kind
    Given a virtual key with its own OpenRouter credential
    When the gateway asks for the key's configuration
    Then its one provider is an OpenAI-compatible endpoint on OpenRouter
    And it carries the handle "openrouter", so a model named "openrouter/<model>" reaches it

  @integration
  Scenario: Another key in the same project never reaches a key's own credential
    Given a virtual key with its own Anthropic credential in a project with its own provider
    And a second virtual key in the same project without one
    When the gateway asks for the second key's configuration
    Then it routes to the project's provider
    And nothing in it names or carries the first key's credential

  @integration
  Scenario: Replacing the credential keeps the key, its budget and its spend
    Given a virtual key with its own credential and a blocking budget
    When the credential is replaced with another one
    Then the key keeps its id and its budget
    And the gateway configuration carries the new secret and not the old one

  @integration
  Scenario: Clearing the credential is explicit
    Given a virtual key with its own credential
    When it is updated without naming the credential
    Then the credential is still set
    When it is updated with the credential set to null
    Then the credential is gone and the key routes to its scopes' providers again

  @unit
  Scenario: Every kind maps onto the model provider fields the gateway already translates
    Given a credential of each kind
    When it is mapped for the gateway
    Then each kind lands on the provider type and key names a model provider of that type uses

  @integration
  Scenario: The stored credential is sealed with the deployment's credentials cipher
    Given a virtual key stored in Postgres with its own credential
    Then the stored row holds no secret in clear
    And every read of the key shows only the credential's kind, base URL and models
    And only the bundle read opens the secret

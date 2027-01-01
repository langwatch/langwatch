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

  @integration
  Scenario: Revoking a key deletes its credential
    Given a virtual key with its own credential
    When the key is revoked
    Then the key reads as revoked and shows no credential
    And the provider secret is no longer stored anywhere

  @integration
  Scenario: Revoking again deletes a credential an earlier revoke left behind
    Given a revoked virtual key that still stores a credential
    When the key is revoked again
    Then the credential is gone and the key keeps its first revocation time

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

  @integration
  Scenario: Replacing or clearing the stored credential rewrites the sealed column
    Given a virtual key stored in Postgres with its own credential
    When the credential is replaced
    Then the sealed value opens to the new secret only
    When the credential is cleared
    Then the column is empty and nothing opens

  @integration
  Scenario: Writing a key's own credential needs provider manage
    Given an API key that may create and update virtual keys but not manage model providers
    When it creates a key with its own credential, or sets one on an existing key
    Then it is refused with 403 and the stored credential is unchanged
    And it can still rename the key

  @integration
  Scenario: A credential endpoint the outbound address policy refuses is refused on write
    Given a credential whose base URL is a cloud metadata address
    When a key is created with it
    Then it is refused with 400 naming the field, and no key is created

  @unit
  Scenario: A credential endpoint never carries a user name or password
    Given a credential whose base URL holds a user name and password
    Then the input is refused, so no read can show them

  @integration
  Scenario: An OpenAI credential can name the address it calls
    Given a virtual key created with an OpenAI key and the address "https://eu.api.openai.com/v1"
    When the gateway asks for the key's configuration
    Then its one provider is OpenAI at that address with the key's secret
    And reads of the key show the address and not the secret

  @integration
  Scenario: Changing the address of an OpenAI credential takes the key again
    Given a virtual key with its own OpenAI credential
    When it is updated with only a new address
    Then it is refused with 422 and the stored credential is unchanged
    When it is updated with the new address and the key
    Then the gateway configuration carries the new address

  @integration
  Scenario: An OpenAI address the outbound address policy refuses is refused on write
    Given an OpenAI credential whose address is a link-local address
    When a key is created with it
    Then it is refused with 400 naming "base_url", and no key is created

  @unit
  Scenario: An OpenAI address is an https URL without a user name or password
    Given an OpenAI credential whose address is not https, or holds a user name or password
    Then the input is refused
    And an OpenAI credential without an address is accepted and calls OpenAI's default one

  @integration
  Scenario: A credential that will not open dispatches to nothing
    Given a virtual key whose stored credential will not open or does not read
    When the gateway asks for the key's configuration
    Then it has no provider at all, and none of the project's

  @integration
  Scenario: The staff dispatch chain shows only the key's own credential
    Given a virtual key with its own OpenRouter credential
    When staff read its dispatch chain
    Then the chain is the key's own credential as an OpenAI-compatible provider, and nothing else

  @unit
  Scenario: The model list offers an OpenRouter model under the credential's kind
    Given a key whose one credential is OpenRouter, allowing a model whose id has a slash
    When the gateway lists the key's models
    Then it lists the model as "openrouter/<model>", the name dispatch serves

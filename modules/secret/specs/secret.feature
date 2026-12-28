@integration
Feature: Canonical project-secret lifecycle

  Scenario: Every transport uses one service
    Given the process has constructed one Secret service
    When app tRPC or modern REST manages a project secret
    Then the transport calls that service from the App context
    And no transport constructs a Secret repository

  Scenario: The modern public API is validated REST
    When a client calls the collection or item route below /api/v1/secret, /api/v1/secrets, or /api/secret
    And it selects `latest` by omitting the version or sends X-API-Version to select v1
    Then the request input is validated by its Zod 4 contract
    And the response is validated by its Zod 4 contract
    And the endpoint delegates to the canonical Secret service
    And it is not cached and explicitly opts out of generic rate and resource limits
    And its remaining bounds are the input-size ceiling and 50 secrets per project

  Scenario: Legacy REST remains a thin compatibility transport
    When a released client calls the old unversioned REST family
    Then the compatibility transport delegates to the canonical Secret service
    And its existing URL, request, response, auth, and deprecation behaviour are the compatibility target
    And known actor-attribution and duplicate-message parity gaps remain in the review ledger
    And generated OpenAPI publishes the legacy REST family and all three modern REST prefixes
    And no public RPC route exists below /api/secrets/{version}/secrets.*

  Scenario: An authorised credential chooses a project
    Given a credential can access more than one project
    When it calls modern REST with a projectId in the validated input
    Then transport authorisation checks that exact project before dispatch
    And the handler calls the service with that projectId

  Scenario: Writes use the authenticated user actor
    Given a Secret create or update request from a credential bound to a user
    When the handler needs audit attribution
    Then the write is attributed to that user

  Scenario: A key bound to no user writes as the first member of the project's team
    Given a legacy project API key, bound to no user
    And the project's team has members
    When it creates or replaces a project secret
    Then the write succeeds as it did on main
    And it is attributed to the first member bound to the project's team

  Scenario: A key bound to no user is refused when the project's team has no member
    Given a legacy project API key, bound to no user
    And nobody is bound to the project's team
    When it creates or replaces a project secret
    Then it is refused with the handled code authenticated_actor_required
    And no secret is written

  Scenario: Secret values never leave the boundary
    Given a project secret is stored encrypted
    When its metadata is listed or read
    Then the response contains its id, name, project and timestamps
    And the response contains neither its value nor its encrypted value

  Scenario: One at-rest format for every process
    Given a project secret encrypted and stored by one LangWatch process
    When a different process reads that row under the same key
    Then it recovers the stored value unchanged
    And a value that process writes back is readable by the first

  Scenario: A key that is not the key refuses rather than guesses
    Given a stored secret encrypted under one key
    When a process reads it under a different key, or the row has been altered
    Then the read fails and no partial value is returned
    And a key that does not decode to 32 bytes is refused when the process composes, not when a customer reads

  Scenario: A process with no key composes no secret service
    Given a process configured with no stored-secret key, or no database
    When it composes
    Then it names the absence at boot
    And it mounts no secret transport, rather than one that fails on every request
    And a host that already owns a secret service can still supply one

  @unit
  Scenario: The feature that owns a reserved name stores its credential once
    Given application composition reserves a secret name for another feature
    When that feature stores its credential under the name
    Then the value is stored encrypted, attributed to the actor it names, outside the project limit
    And a writer that raced it is answered with the value stored first
    And a name that is not reserved is refused without a write

  @unit
  Scenario: The feature that owns a reserved name replaces a credential that stopped working
    Given a project stores a credential under a reserved name
    When the feature that owns the name replaces it with a new value
    Then the stored value is the new one, attributed to the actor it names
    And a replace with nothing stored yet stores the value
    And a name that is not reserved is refused without a write

  @unit
  Scenario: A replace over a credential another writer already replaced writes nothing
    Given a project stores a credential under a reserved name
    When the owner replaces a value that is no longer the stored one
    Then nothing is written and the stored value is answered
    And a write that finds the row changed in between answers the other writer's value
    And a write that finds the row deleted in between stores its own value

  @unit
  Scenario: A credential the cipher refuses for another reason is never replaced
    Given a reserved row the cipher refuses as malformed, not as sealed under another key
    When a feature reads it or tries to replace it
    Then the call fails as unreadable and the row is left unchanged

  @unit
  Scenario: A feature reads its reserved credential alone, as absent, readable or unreadable
    Given a project stores several secrets, one of them unreadable under the deployment's key
    When the feature that owns a reserved name reads that name
    Then it is told whether the name is absent, holds a value, or holds a row the key cannot open
    And no other secret in the project can fail that read
    And a name that is not reserved is refused

  @unit
  Scenario: A credential this deployment's key cannot open is replaced by the version it was seen at
    Given a project stores a credential under a reserved name that the deployment's key cannot open
    When the owner replaces it, saying it saw the row unreadable
    Then the new value is stored over the unreadable row
    And a replace that finds another writer already replaced the row answers that writer's value
    And a replace that says it saw a value, over a row now unreadable, is refused

  Scenario: Product-owned secrets are hidden and immutable
    Given application composition reserves a secret name for another feature
    When a caller lists, reads, updates, deletes, or creates that name
    Then listing omits it
    And direct access does not confirm that it exists

  @unit
  Scenario: A process reads only the secrets a config names
    Given a project stores several secrets, one of them under a reserved name
    When a process reads the secrets an agent or workflow config references
    Then only the named secrets are decrypted and returned
    And a reserved name is answered as a name nothing is stored under
    And a config that names no secret reads nothing

  @unit
  Scenario: A secret the config does not name cannot fail the read
    Given a project stores a secret that cannot be read under the deployment's key
    When a process reads secrets a config names, and that one is not among them
    Then the read succeeds with the named values
    And naming that secret is refused with the handled code secret_unreadable

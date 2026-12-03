Feature: A virtual key records its lineage and stops with its person
  Every virtual key records, once at creation, the person and the requesting API key it descends
  from. Resolve-key refuses a key whose person is out of standing, and an organisation where nobody
  is in standing creates no virtual key by any route. See
  dev/docs/adr/210-credentials-record-their-lineage-and-stop-with-their-person.md.

  @unit @integration
  Scenario: A virtual key made through an API key records that key and its person
    Given a service key whose person is Alice
    When it creates a virtual key with no principal
    Then the virtual key records Alice as its person and the service key as its requesting key

  @unit
  Scenario: A virtual key for a principal records the principal as its person
    Given Alice is signed in
    When she creates a virtual key for Bob
    Then the virtual key records Bob as its person

  @unit
  Scenario: A virtual key made by a signed-in person records that person
    Given Alice is signed in
    When she creates a virtual key with no principal
    Then the virtual key records Alice as its person and no requesting key

  @unit
  Scenario: A product-managed virtual key records no person
    Given a virtual key the product provisions for a project, with no principal and no requester
    When it is created
    Then it records no person and no requesting key

  @unit
  Scenario: The virtual key routes name the key or person a create came in as
    Given a call on the virtual key routes
    When the caller is an API key, a project-bound access token or a legacy project key
    Then the API key and its owner, the token's person, or nobody is named as the requester

  @integration
  Scenario: A suspended organisation creates no virtual key by any route
    Given an organisation where no member is in standing
    When anyone creates a virtual key there
    Then it is refused with "organization_suspended"
    And no key is written

  @integration
  Scenario: A virtual key stops when the person it descends from loses standing
    Given a virtual key whose person is Alice
    When it is presented to resolve-key while Alice is out of standing
    Then resolve-key refuses it with 403 "virtual_key_disabled" and signs no token

  @integration
  Scenario: A virtual key answers to its lineage person over its principal
    Given a virtual key whose lineage person is Alice and whose principal is Bob
    When it is presented while Alice is out of standing and Bob stands
    Then resolve-key refuses it with 403 "virtual_key_disabled"
    And when only Bob is out of standing, it resolves

  @integration
  Scenario: A virtual key written before lineage answers to its principal
    Given a virtual key with no lineage whose principal is Bob
    When it is presented while Bob is out of standing
    Then resolve-key refuses it with 403 "virtual_key_disabled"

  @integration
  Scenario: A virtual key with no person keeps resolving
    Given a virtual key with no lineage and no principal
    When it is presented to resolve-key
    Then it resolves and no standing is asked

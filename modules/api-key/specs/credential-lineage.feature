Feature: An API key records its lineage and stops with its person
  Every API key records, once at creation, the person and the requesting key it descends from.
  A key resolves only while that person is in standing, and an organisation where nobody is in
  standing creates no key by any route.
  Decision: dev/docs/adr/210-credentials-record-their-lineage-and-stop-with-their-person.md

  @unit
  Scenario: A key made by a person records that person
    Given Alice is signed in
    When she creates a service key, or a personal key for Bob
    Then the service key records Alice as its person and no requesting key
    And the personal key records Bob, its owner, as its person

  @unit @integration
  Scenario: A chain of service keys still resolves to a person
    Given Alice created a service key
    When that key creates a second key and the second creates a third
    Then every key records Alice as its person
    And each records the key that created it as its requesting key

  @unit
  Scenario: A key minted under a parent key carries the parent's person
    Given a service key Alice created
    When a run key is minted under it with no requesting key named
    Then the run key records Alice as its person and the service key as its requesting key

  @unit
  Scenario: A project key provisioned through an API key descends from that key
    Given a service key Alice created
    When it provisions a project through the projects API
    Then the project's service key records Alice and that service key as its lineage
    And the service key bounds none of the new key's grants

  @unit @integration
  Scenario: A key stops when the person it descends from loses standing
    Given a service key Alice created, and a key that service key created
    When Alice is deactivated, erased or her membership is disabled
    Then neither key resolves

  @unit
  Scenario: A key whose person is in standing keeps working
    Given a service key Alice created
    When it is presented while Alice is in standing
    Then it resolves

  @unit
  Scenario: A key with no lineage keeps today's behaviour
    Given a key written before lineage was recorded, owned by Carol
    When Carol is out of standing
    Then the key does not resolve, its owner standing in for its person

  @unit
  Scenario: A suspended organisation creates no API key by any route
    Given an organisation where no member is in standing
    When anyone creates an API key there
    Then it is refused with "organization_suspended"
    And no key is written

  @unit
  Scenario: A staff access key is still minted in a suspended organisation
    Given an organisation where no member is in standing
    When a platform operator's approved staff access key is minted there
    Then the key is written

  @unit @integration
  Scenario: A project provisioned in a suspended organisation is not written
    Given an organisation where no member is in standing
    When a key provisions a project there through the projects API
    Then it is refused with "organization_suspended"
    And no project is written

  @unit @integration
  Scenario: A suspension revokes the keys that descend from the person in every organisation
    Given a service key Sam created in an organisation he shares with Ravi, and a key Ravi created
    When Sam is suspended
    Then the key that descends from Sam is revoked with the cause "suspended"
    And the key Ravi created keeps working

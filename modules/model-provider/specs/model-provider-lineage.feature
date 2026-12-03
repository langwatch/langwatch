Feature: A model provider records its lineage
  A model provider records, once when it is created, the person and the requesting API key it
  descends from, and an organisation where nobody is in standing creates none by any route. A
  model provider authenticates nobody, so nothing stops at request time. See
  dev/docs/adr/210-credentials-record-their-lineage-and-stop-with-their-person.md.

  @unit @integration
  Scenario: A model provider made through an API key records that key and its person
    Given a service key whose person is Alice
    When it creates a model provider
    Then the model provider records Alice as its person and the service key as its requesting key

  @unit
  Scenario: A model provider made by a signed-in person records that person
    Given Bob is signed in
    When he creates a model provider
    Then the model provider records Bob as its person and no requesting key

  @unit
  Scenario: An update leaves a model provider's lineage alone
    Given a model provider Bob created
    When a service key updates it
    Then its lineage is not written again

  @integration
  Scenario: A suspended organisation creates no model provider by any route
    Given an organisation where no member is in standing
    When anyone creates a model provider there
    Then it is refused with "organization_suspended"
    And no model provider is written

  @unit
  Scenario: The model provider key route names the key a create came in on
    Given a request on the project key's model provider route
    When it creates a model provider
    Then the application is told the API key and its owner the request came in as

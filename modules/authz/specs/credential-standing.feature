Feature: Authz answers the standing a credential is held to
  One question, asked of authz's own standing record and the memberships it already reads: is
  this person in standing in this organisation, and is anyone? Credentials stop with a person out
  of standing, and an organisation where nobody stands creates none. See
  dev/docs/adr/210-credentials-record-their-lineage-and-stop-with-their-person.md.

  @unit
  Scenario: A person in standing keeps their credentials working
    Given Alice is an enabled member with no standing record
    When her standing is asked
    Then she and the organisation are in standing

  @unit @integration
  Scenario: A deactivated, erased or disabled person is out of standing
    Given Alice is deactivated, erased, or her membership is disabled
    When her standing is asked
    Then she is out of standing
    And the organisation stays in standing while another enabled member is

  @unit
  Scenario: A person removed from the organisation keeps the standing their account has
    Given Alice holds no membership of the organisation
    When her standing there is asked
    Then she is in standing

  @unit @integration
  Scenario: An organisation with no members yet stands
    Given an organisation that has no members at all
    When its standing is asked
    Then it is in standing

  @unit @integration
  Scenario: An organisation where nobody stands is suspended
    Given every member of an organisation is deactivated or disabled
    When its standing is asked
    Then it is not in standing

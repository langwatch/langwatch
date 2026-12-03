Feature: Authz answers the standing a credential is held to
  One question, asked of authz's own standing record, the memberships and the grants it already
  reads: is this person in standing in this organisation, and is anyone? Credentials stop with a
  person out of standing, and an organisation where nobody stands creates none. See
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

  @unit @integration
  Scenario: A person removed from the organisation is out of standing there
    Given Alice held a grant in the organisation
    When her membership is removed by an administrator, the directory or her erasure
    Then she is out of standing in that organisation
    And a membership that was disabled before the removal leaves her out of standing too

  @unit @integration
  Scenario: A removed Developer whose one grant was on their personal team is out of standing there
    Given Dana held a Developer seat, whose one grant is on her personal team
    When her membership is removed
    Then she is out of standing in that organisation
    And an organisation whose members were all such Developers, all removed, is not in standing

  @unit
  Scenario: A person who never belonged to the organisation keeps the standing their account has
    Given Alice never held a membership or a grant in the organisation
    When her standing there is asked
    Then she is in standing

  @unit @integration
  Scenario: An organisation that never had a member stands
    Given an organisation that has never had a member
    When its standing is asked
    Then it is in standing

  @unit @integration
  Scenario: An organisation whose members were all removed is suspended
    Given every member of an organisation was removed or erased
    When its standing is asked
    Then it is not in standing

  @unit @integration
  Scenario: An organisation where nobody stands is suspended
    Given every member of an organisation is deactivated or disabled
    When its standing is asked
    Then it is not in standing

  @unit
  Scenario: A deactivation handed to authz directly changes standing at once
    Given Alice is an enabled member
    When her deactivation is handed to authz with its stored stamp
    Then she is out of standing before the deactivated fact is folded
    And folding that fact later changes nothing, while a later reactivation still applies

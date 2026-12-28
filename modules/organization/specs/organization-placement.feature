Feature: New organizations start on a placement while a switch is on

  A placement is one database on a managed ClickHouse server that many organizations share, away
  from the shared server. As a platform operator I want new sign-ups to start there, from a switch
  on the ops page, so the shared server stops growing without a deploy. The organization's row
  stores its placement from the first moment, so its first statement already goes there. A
  deployment without a placement, every self-hosted install included, sees no change.
  The decision is ADR-293.

  Rule: a sign-up stores the placement only when exactly one can be chosen

    @unit
    Scenario: The switch for new organizations is off unless an operator turns it on
      When the flag release_new_organizations_on_placement is read from the registry
      Then it is a system flag, off by default, and off while its stored value cannot be read

    @unit
    Scenario: A sign-up starts on the placement while the switch is on
      Given the deployment has one prepared placement and the switch is on
      When a person founds an organization
      Then the organization is recorded on that placement

    @unit
    Scenario: A sign-up starts on the shared server while the switch is off
      Given the deployment has one placement and the switch is off
      When a person founds an organization
      Then the organization is recorded on no placement

    @unit
    Scenario: A deployment without a placement never asks for the switch
      Given the deployment has no placement
      When a person founds an organization
      Then the organization is recorded on no placement
      And the switch is not read

    @unit
    Scenario: With two placements a sign-up starts on the shared server
      Given the deployment has two placements and the switch is on
      When two people each found an organization
      Then both organizations are recorded on no placement
      And one warning names the placements

    @unit
    Scenario: A sign-up starts on the shared server until the placement is prepared
      Given the deployment has one placement, which was never prepared, and the switch is on
      When two people each found an organization
      Then both organizations are recorded on no placement
      And one warning names the task that prepares it

    @integration
    Scenario: Only the move task's record makes a placement prepared
      Given a placement with no record, then with the record of a move, then recorded as prepared
      When each time it is asked whether the placement is prepared
      Then only the last answer is yes

    @unit
    Scenario: A sign-up never fails because its placement cannot be chosen
      Given the switch or the list of placements cannot be read
      When a person founds an organization
      Then the organization is created and recorded on no placement

    @unit
    Scenario: The log says where each sign-up started
      When a person founds an organization
      Then one info line names the organization, its placement or shared, and why

    @unit
    Scenario: Only a sign-up is given a placement
      Given the deployment has one placement and the switch is on
      When an organization is provisioned, or made for a self-hosted customer or for the system
      Then the organization is recorded on no placement
      And the switch is not read

  Rule: the placement is stored in the transaction that creates the organization

    @integration
    Scenario: The placement is stored with the organization
      When an organization is created on a placement
      Then its row has the placement from the transaction that created it

    @integration
    Scenario: A sign-up that fails leaves no organization on the placement
      When creating an organization on a placement fails, in its transaction or at the founder's grants
      Then no organization is stored

  Rule: a placement is no organization

    @unit
    Scenario: The record of private routes passes over placements
      Given the deployment routes one organization to its own server and has one placement
      When the private routes are recorded
      Then only the organization is recorded as private

    @integration
    Scenario: Recording a private route keeps the placement of an organization
      Given an organization on a placement
      When its own ClickHouse and S3 routes are recorded
      Then its placement stays and its S3 label is stored

Feature: A suspension revokes the suspended person's virtual keys
  Account suspension (ADR-209) asks gateway to revoke every live virtual key of an organization
  only the suspended person belongs to, and, in an organization shared with other members, only
  the keys that person created or that are attributed to them, each through the single revoke's path.

  @unit
  Scenario: A suspension revokes every live virtual key of the organization
    Given an organization with live, already revoked and product-managed virtual keys
    When its keys are revoked for a suspension
    Then each live key is revoked through the single revoke's path and only those are counted
    And another organization's key stays live

  @unit
  Scenario: Revoking an organization's virtual keys twice changes nothing more
    Given the organization's keys were already revoked
    When they are revoked again
    Then it answers 0 and announces nothing more

  @unit
  Scenario: A suspension revokes the person's virtual keys in a shared organization
    Given an organization with a key Sam created, a key attributed to Sam, a key another member created and an already revoked key of Sam's
    When Sam's keys in that organization are revoked for a suspension
    Then the key Sam created and the key attributed to Sam are revoked through the single revoke's path and counted 2
    And the other member's key stays live
    And a key of Sam's in an organization not named stays live

  @unit
  Scenario: A suspension in a shared organization leaves product-managed keys live
    Given an organization shared with other members, where Sam's chat minted the project's Langy key
    When Sam's keys in that organization are revoked for a suspension
    Then the Langy key stays live, since a product-managed key answers to no person (ADR-210)

  @unit
  Scenario: Revoking a person's virtual keys twice changes nothing more
    Given Sam's keys in the organization were already revoked
    When they are revoked again
    Then it answers 0 and announces nothing more

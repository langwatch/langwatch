Feature: A suspension revokes a sole-member organization's virtual keys
  Account suspension (ADR-209) asks gateway to revoke every live virtual key of an organization
  only the suspended person belongs to, through the single revoke's path.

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

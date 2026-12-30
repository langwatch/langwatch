Feature: A suspension revokes a person's API keys
  Account suspension (ADR-209) asks api-key to revoke the keys a person owns and every key of the
  organizations only they belong to, with the cause "suspended", so the CLI never remints them.

  @unit @integration
  Scenario: A suspension revokes the person's keys and their sole-member organizations' keys
    Given Sam owns keys in two organizations and "org_sam" has only Sam as a member
    When the suspension revokes keys for Sam naming "org_sam"
    Then every key Sam owns and every key of "org_sam" is revoked with the cause "suspended"
    And another person's key in an organization not named stays live
    And each revoked key's cached answer is forgotten and its grants released

  @unit @integration
  Scenario: Revoking for a suspension twice changes nothing more
    Given the suspension already revoked Sam's keys
    When it revokes them again
    Then it answers 0 and a key revoked earlier for another cause keeps that cause

  @unit @integration
  Scenario: A key being created as the suspension runs is never activated
    Given a key of "org_sam" was written and is waiting to be activated
    When the suspension revokes keys for Sam naming "org_sam"
    Then activating that key is refused with "api_key_already_revoked"
    And the suspension does not count it as a key it revoked

  @unit @integration
  Scenario: A key left waiting longer than a day is never activated
    Given a key was written to wait for its activation more than a day ago
    When it is activated
    Then it is refused with "api_key_already_revoked"
    And a suspension stamps keys that waited up to two days, so no activation still in flight can slip past it

  @integration
  Scenario: A key activation and a suspension racing on one key never leave it usable
    Given a key is waiting to be activated
    When the suspension holds the key while its activation waits
    Then the activation is refused with "api_key_already_revoked"
    When the activation holds another key while the suspension waits
    Then the suspension revokes that key as a live one

  @unit
  Scenario: A suspension retires the legacy project keys of the person's own organizations
    Given project "P1" has a live legacy key and project "P2" a legacy key revoked earlier
    And a request with P1's legacy key was answered, so its answer is held in the cache
    When the suspension retires the legacy project keys of "P1" and "P2"
    Then only P1's key is rotated and it answers 1
    And the next request with P1's old key is refused at once, the held answer forgotten

  @unit
  Scenario: Retiring legacy project keys twice changes nothing more
    Given the suspension already retired the legacy keys of "P1" and "P2"
    When it retires them again
    Then it answers 0

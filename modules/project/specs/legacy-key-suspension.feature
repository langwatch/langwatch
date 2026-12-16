Feature: A suspension retires the legacy keys of a person's projects
  Account suspension (ADR-209) asks project to rotate the legacy `apiKey` column of every project
  in the organizations only the suspended person belongs to, so no door resolves it again.

  @unit
  Scenario: A suspension rotates only the live legacy keys and answers them
    Given project "P1" has a live legacy key and project "P2" a legacy key revoked earlier
    When the suspension retires the legacy keys of "P1" and "P2" for the operator
    Then P1's key holds a value that never authenticates and P2's is untouched
    And it answers P1 with the key it retired
    And a "project.apiKey.revoked" audit row names the operator for P1 only
    And no customer-facing notice of the revocation is sent

  @unit
  Scenario: A suspension leaves the governance project's key alone
    Given an organization's hidden governance project with a live legacy key
    When the suspension retires the legacy keys of that project
    Then its key is not rotated and nothing is answered

  @unit
  Scenario: Retiring the legacy keys of a project twice answers nothing more
    Given the suspension already retired P1's legacy key
    When it retires it again
    Then nothing is rotated and it answers no key

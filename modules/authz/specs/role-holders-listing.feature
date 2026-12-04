Feature: Roles & access lists only the holders an administrator manages
  Langy mints a short-lived key for each chat turn, holding at most the asking
  person's own access in one project. Those keys, and any key already revoked,
  are not role holders an administrator manages, so the organization's grant
  listing leaves them out while their grants keep working for as long as the
  key lives.

  @integration
  Scenario: A Langy session key is not listed as a role holder
    Given a project where a Langy session key holds a grant
    And an API key an administrator made holds a grant on the same project
    When the organization's role holders are listed
    Then the administrator's key is listed
    And the Langy session key is not

  @integration
  Scenario: A revoked key's leftover grant is not listed as a role holder
    Given an API key an administrator made that was revoked with its grant still stored
    When the organization's role holders are listed
    Then the revoked key is not listed

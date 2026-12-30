Feature: Langy revokes its session key through the API key module
  A Langy session key is a system-managed key the API key module owns. When a
  chat ends, Langy asks that module to revoke it, so the key's grants are
  released with it instead of staying behind as role holders.

  @unit
  Scenario: Langy revokes its session key through the API key module
    Given a live Langy session key scoped to the chat's project
    When the chat ends and Langy revokes the key
    Then Langy asks the API key module to revoke it as a system-managed key in the project's organization

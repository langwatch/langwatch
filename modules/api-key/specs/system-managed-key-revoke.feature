Feature: Revoking a key the platform minted for itself releases its grants
  Langy mints a system-managed session key for each chat. When the chat ends,
  Langy revokes it through ApiKeyApi.revokeSystemManagedKey, which retires the
  key and releases its grant rows, so no role holder is left behind for an
  administrator to find in Roles & access.

  @integration
  Scenario: A Langy session key that ends releases its grants
    Given a live Langy session key with a project grant
    When it is revoked as a system-managed key
    Then the key stops resolving
    And its grants are released once, and a second revoke answers false
    And a customer key revoked the same way is left alone


  @unit
  Scenario: The hourly sweep releases the grants of the Langy session keys it retires
    Given a Langy session key past its expiry with a custom-role grant
    And a Langy session key that has not expired yet
    When the hourly sweep runs
    Then the elapsed key is revoked, its cached answer is forgotten and its grants and custom role are released
    And the live key keeps its grants
    And a second sweep releases nothing more

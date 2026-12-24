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


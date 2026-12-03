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

  @unit
  Scenario: A release the hourly sweep could not finish is tried again
    Given a system key revoked in the last seven days whose grants were not released
    When the hourly sweep runs
    Then its grants and custom role are released, though the key was already revoked
    And a key whose mint never finished keeps its grants until it can no longer be activated, then loses them
    And a key whose release fails does not stop the others
    And the run fails, so it is retried and the next hourly run tries the key again

  @unit
  Scenario: A background step releases the grants revoked system keys still hold
    Given revoked Langy session, agent sandbox and workflow run keys that still hold grants
    And a live Langy session key and revoked customer keys that hold grants
    When the release step runs after the deploy
    Then the revoked system keys' grants and custom roles are released through the revoke path
    And the live key, a key still waiting for its activation and the customer keys keep theirs
    And a page with a key whose grants could not be released fails before its checkpoint, so a retry repeats it
    And the step saves its place after each page, resumes from it, and a second run releases nothing
    And no key waits for its role's deletion to be readable, and a page is at most 50 keys
    And a dry run releases nothing and saves no checkpoint

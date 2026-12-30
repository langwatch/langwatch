Feature: Langy's gateway virtual key
  Langy calls models through the AI gateway on a virtual key of its own,
  one per project, which customers never see in their key listings.

  @unit
  Scenario: Langy mints its project's gateway key on first need and keeps it
    Given a project with no Langy key stored
    When Langy needs its credentials for that project
    Then the gateway mints a key named "Langy", owned by no user and scoped to only that project
    And the key is marked as managed by Langy
    And its secret is stored under the project's reserved Langy secret name

  @unit
  Scenario: A project's stored Langy key is reused, never minted again
    Given a project that already stores its Langy key
    And the gateway still accepts that key
    When Langy needs its credentials for that project
    Then the stored key is used
    And the gateway mints nothing

  @unit
  Scenario: A revoked Langy key is replaced on the next turn
    Given the project's stored Langy key was revoked, disabled, has expired or no longer exists
    When the next turn needs Langy's credentials for that project
    Then the gateway mints a new Langy key for the project
    And its secret replaces the stored one under the reserved Langy secret name
    And the turn runs on the new key instead of failing with virtual_key_revoked

  @unit
  Scenario: A worker booted on a replaced Langy key is not reused
    Given a conversation's worker was booted with the project's previous Langy key
    When a turn arrives carrying the project's new Langy key
    Then the turn's probe asks for a worker on the new key, so it reads as a miss
    And the manager replaces the old worker instead of reusing it

  @unit
  Scenario: Two first chats racing on one project agree on one key
    Given two first chats start on one project at once
    When both mint a key and store it
    Then both use the key that was stored first
    And the key the other chat minted is revoked

  @unit
  Scenario: Two turns replacing a revoked Langy key agree on one key
    Given the project's stored Langy key was revoked
    And two turns each mint a replacement
    When the other turn's replacement is stored over this turn's
    Then this turn uses the stored replacement
    And the key this turn minted is revoked, so no live Langy key is left unstored

  @unit
  Scenario: A failed revoke of an unstored Langy key does not fail the turn
    Given another turn's key was stored over the key this turn minted
    And the gateway refuses to revoke the key this turn minted
    When this turn settles
    Then the turn runs on the stored key
    And the failed revoke is logged with the project and the minted key's id, never its secret

  @unit
  Scenario: A failed check of the stored Langy key does not fail the turn
    Given a project that already stores its Langy key
    And the gateway cannot say whether that key still serves
    When Langy needs its credentials for that project
    Then the stored key is used
    And the gateway mints nothing
    And the failed check is logged

  @unit
  Scenario: A Langy key minted but not stored is revoked when the store fails
    Given a project whose Langy key store refuses the write
    When Langy mints a key for that project
    Then the minted key is revoked
    And the store's error reaches the caller
    And a failed revoke is logged with the project and the minted key's id, never its secret

  @unit
  Scenario: A replaced Langy key that was disabled is revoked
    Given the project's stored Langy key is disabled or expired, not revoked
    When Langy replaces it
    Then the old key is revoked once the replacement is stored
    And a failed revoke of the old key is logged and does not fail the turn

  @unit
  Scenario: A revoked or unknown stored Langy key is not revoked again
    Given the project's stored Langy key is already revoked, or the gateway does not know it
    When Langy replaces it
    Then no revoke is requested for the old key

  @unit
  Scenario: A stored Langy key the cipher refuses for another reason is never replaced
    Given the stored Langy key is refused by the cipher as malformed, not as sealed under another key
    When Langy needs its credentials for that project
    Then the turn fails and no key is minted or revoked

  @unit
  Scenario: A Langy key sealed under another encryption key is replaced and its strays revoked
    Given the project's stored Langy key cannot be opened under this deployment's encryption key
    When Langy needs its credentials for that project
    Then the gateway mints a replacement stored over that row by the version it was seen at
    And the warning names only the project and says our encryption key cannot open the stored key
    And only the turn whose key was stored then revokes the project's other live Langy keys created at or before the stored one
    And a Langy key created after the stored one is left alone
    And a key is swept only when it is this organisation's, owned by no user and scoped to exactly this project
    And the stored key, user keys and other projects' keys are left alone
    And two turns starting at once leave exactly one live Langy key
    And the next turn uses the stored replacement without minting again
    And a failed sweep or revoke is logged and does not fail the turn

  @unit
  Scenario: An unreadable secret that is not Langy's key does not stop Langy
    Given a project stores a Langy key and another secret that cannot be read
    When Langy needs its credentials for that project
    Then the stored Langy key is used

  @unit
  Scenario: A conversation's credentials resolve once the project's Langy key is provisioned
    Given the process composes Langy with the gateway and project secrets
    When a conversation asks for the project's Langy key
    Then it receives the provisioned key instead of a "Langy is not enabled" refusal

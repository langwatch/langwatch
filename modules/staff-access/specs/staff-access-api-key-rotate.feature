Feature: An agent rotates or revokes one API key after its operator approves it with a passkey
  An operator's agent may ask to rotate or revoke one API key in one organization. The request
  names the organization, the key and the action; the operator's passkey signs them, and the
  approved session runs that one write and ends. Rotation keeps the key and swaps its secret, so
  the old secret is refused at once. ADR-220, ADR-202, ADR-218.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key
    And ACME holds a live API key "Mirror egress"

  @unit
  Scenario: An api-key request names one key and one action and nothing else
    Given a request body for "api-key:rotate" naming ACME, the key and "rotate"
    Then it is a valid request
    And one without the key, without an organization, with functions, with a second scope or with domains to ban is refused as invalid
    And a request for any other scope naming a key is refused as invalid

  @unit
  Scenario: The passkey signs the key and the action
    Given a pending "api-key:rotate" request naming the key and "rotate"
    When the approval hash is computed for another key, another key name or "revoke"
    Then the hashes differ

  @unit
  Scenario: Approving a key rotation needs the organization's name typed
    Given a pending "api-key:rotate" request
    Then approving it needs the organization's name typed, with or without spend

  @integration
  Scenario: The approved session rotates exactly the signed key, answers the secret once and ends
    Given Olivia approved rotating "Mirror egress" with her passkey
    When the agent posts the key and "rotate" with the session's ops token
    Then the answer carries a new secret for the same key id
    And the old secret is refused and the new one is accepted
    And the session is ended, with a trail row for the call that holds no secret
    And ACME's audit log records the rotation with Olivia as the approver and no secret

  @integration
  Scenario: The approved session revokes exactly the signed key
    Given Olivia approved revoking "Mirror egress" with her passkey
    When the agent posts the key and "revoke" with the session's ops token
    Then the key is revoked and its secret is refused
    And the answer carries no secret
    And ACME's audit log records the revocation

  @integration
  Scenario: A customer audit row that cannot be written is tried three times and the secret still answered
    Given Olivia approved rotating "Mirror egress" with her passkey
    And ACME's audit log refuses every write
    When the agent posts the key and "rotate" with the session's ops token
    Then the audit row is tried three times
    And the answer still carries the new secret, since the old one already stopped working

  @integration
  Scenario: A body naming another key or another action than the passkey signed is refused
    Given Olivia approved rotating "Mirror egress" with her passkey
    When the agent posts another key, or the same key with "revoke"
    Then it is refused with "staff_api_key_action_mismatch"
    And the key keeps its secret and the session stays usable for the signed write

  @integration
  Scenario: A second write on the same session is refused as ended
    Given Olivia approved rotating "Mirror egress" and the agent rotated it
    When the agent posts the same key again with the same ops token
    Then it is refused as revoked
    And the key keeps the secret the first rotation answered

  @integration
  Scenario: A key revoked after approval answers the refusal and spends the approval
    Given Olivia approved rotating "Mirror egress"
    And an ACME admin revoked "Mirror egress" before the agent ran
    When the agent posts the key and "rotate"
    Then it is refused with "api_key_already_revoked"
    And the session is ended

  @integration
  Scenario: A request naming a key that cannot be rotated is refused before approval
    When an agent asks to rotate an unknown key, a key of another organization, a key LangWatch minted for itself, or a revoked key
    Then the request is refused with "staff_api_key_not_found" or "staff_api_key_already_revoked"
    And no approval is asked for

  @integration
  Scenario: A request to rotate an expired key is refused before approval, revoking it is not
    Given ACME's key "Old CI" expired yesterday
    When an agent asks to rotate it
    Then the request is refused with "staff_api_key_expired"
    And a request to revoke it waits for approval

  @integration
  Scenario: Only an api-key session reaches the rotation route
    Given a redeemed "ops:read" session, and a redeemed "signup:ban-domain" session
    When either posts to the rotation route
    Then the door refuses it and the key is untouched

  @integration
  Scenario: The approval page shows the key and what will happen to it
    Given a pending "api-key:rotate" request naming "Mirror egress" and "rotate"
    Then Olivia's approval page shows ACME, the key's name and id, and that the old secret stops at once
    And the other operators' mail names the key and the action

  @integration
  Scenario: The CLI asks one approval naming the key and prints the new secret once
    When the agent runs "langwatch ops rotate-api-key <key id> --org acme --reason 'Leaked key'"
    Then it asks one "api-key:rotate" approval naming the key and "rotate"
    And once approved it posts the key with the ops token and prints the new secret once

  @integration
  Scenario: The CLI revokes a key through the same approval
    When the agent runs "langwatch ops revoke-api-key <key id> --org acme --reason 'Leaked key'"
    Then it asks one "api-key:rotate" approval naming the key and "revoke"
    And once approved it prints that the key is revoked and prints no secret

  @integration
  Scenario: The CLI refuses a rotation with no reason, no organization or no key before asking
    When the agent runs "langwatch ops rotate-api-key" without a key, without "--org" or without "--reason"
    Then it fails with a validation error and asks for no approval

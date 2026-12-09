Feature: The Ops door signs each change to the plus-address allowlist with a passkey
  The ops module asks the operator's passkey over exactly one change (allow or remove), the
  domains as stored, the reason, an issued moment and a one-use nonce, verifies the signature and
  hands the change to organization, which claims the nonce once. ADR-221, decision 7.

  @unit
  Scenario: An operator's signed allow reaches organization with its nonce
    Given operator Olivia asked to allow "Acme-Labs.example" with the reason "Team testing"
    When she signs the challenge with her passkey and sends the decision
    Then organization is asked to allow "acme-labs.example" as Olivia, with the ceremony's nonce

  @unit
  Scenario: A signature over another change is refused
    Given operator Olivia signed allowing "a.example"
    When the decision sent names "b.example", asks to remove "a.example" or carries another reason
    Then it is refused as a passkey refusal and organization is not asked

  @unit
  Scenario: A signed change is refused after five minutes
    Given operator Olivia signed allowing "a.example" six minutes ago
    When the decision arrives
    Then it is refused with "plus_address_domain_decision_expired" and organization is not asked

  @unit
  Scenario: A name the change would refuse is refused before the passkey is asked
    When an operator asks to allow "com" or "gmail.com"
    Then it is refused with the allowlist's own code and no challenge is issued

  @unit
  Scenario: A listed domain the name checks now refuse can still be removed
    Given "gmail.com" was listed before the name checks refused it
    When an operator signs removing "Gmail.com"
    Then organization is asked to remove "gmail.com" with the ceremony's nonce

  @unit
  Scenario: Only an operator's own session signs a change
    When a session that is not a signed-in user's, or an impersonated one, reaches the signing door
    Then it is refused with a 403 by its own code, never a server error

  @unit
  Scenario: The signing procedures declare their platform permission
    Then asking for the challenge and sending the signed change declare "ops:manage" at the platform

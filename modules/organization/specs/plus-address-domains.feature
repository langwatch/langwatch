Feature: Platform operators keep the list of domains that allow plus-addressed sign-ups
  The organization module owns the PlusAddressDomain table and the rule (ADR-221). An operator's
  change arrives from the ops module's passkey door with a one-use nonce; an approved agent's
  arrives through staff access. Invitations ask the same rule as sign-up. Each refusal is a coded
  HandledError.

  @unit
  Scenario: An operator's signed change allows a domain and it is listed with who, when and how
    When operator Olivia's signed change allows "acme-labs.example" with the reason "Team testing"
    Then the list shows "acme-labs.example" with the reason, Olivia, the time and "ops" as the way it came

  @unit
  Scenario: An operator's signed change removes a domain
    Given "acme-labs.example" is allowlisted
    When operator Olivia's signed change removes it
    Then the list no longer shows it

  @unit
  Scenario: A signed change's nonce is claimed once
    Given operator Olivia's signed change allowed "a.example" and a later one removed it
    When the first change arrives again with the same nonce
    Then it is refused with "plus_address_domain_decision_used"
    And "a.example" stays off the list

  @unit
  Scenario: A change whose nonce cannot be claimed writes nothing
    Given the nonce store cannot be reached
    When operator Olivia's signed change allows "a.example"
    Then the change fails and nothing is allowlisted

  @unit
  Scenario: A domain is stored lowercase in its ASCII form without a leading at sign or dot
    When an operator allows " @Acme-Labs.EXAMPLE. " and "Bücher.example"
    Then "acme-labs.example" and "xn--bcher-kva.example" are allowlisted

  @unit
  Scenario: A name that is not a domain, a public suffix or a consumer mail provider is refused
    When an operator allows "not a domain", "com", "co.uk" or "gmail.com"
    Then it is refused with "plus_address_domain_invalid", "plus_address_domain_bare_suffix" or "plus_address_domain_mail_provider"
    And nothing is allowlisted

  @unit
  Scenario: A domain already allowlisted is refused
    Given "acme-labs.example" is allowlisted
    When an operator allows "ACME-LABS.example"
    Then it is refused with "plus_address_domain_duplicate"

  @unit
  Scenario: Removing a domain that is not listed is refused
    When an operator removes "never-listed.example"
    Then it is refused with "plus_address_domain_not_found"

  @unit
  Scenario: An agent's change records the operator who approved it and the request
    When the agent of operator Olivia allows "acme-labs.example" under staff access request "req_1"
    Then the list shows "acme-labs.example" with Olivia as the operator and "agent" as the way it came

  @unit
  Scenario: An agent's change skips a domain already in that state and writes the rest
    Given "a.example" was allowed in Ops after the agent's approval
    When the agent allows "a.example" and "b.example"
    Then only "b.example" is written, under the agent
    And the answer names "a.example" as already allowed
    And an agent's removal of a domain already removed answers it as already removed

  @unit
  Scenario: The list says whether the rule is enforced here
    Given the installation is self-hosted with no licence
    When an operator reads the list
    Then it answers that the rule is not enforced, with the domains

  @unit
  Scenario: The list is not answered when the licence cannot be checked
    Given the licence store does not answer
    When an operator reads the list
    Then the read fails rather than answering that the rule is not enforced

  @integration
  Scenario: The migration allowlists langwatch.ai once
    Given the PlusAddressDomain table was created by its migration
    Then "langwatch.ai" is listed once with "seed" as the way it came
    And running the migration's insert again leaves one row

  @integration
  Scenario: The allowlist read finds a domain by any of its parents
    Given the PlusAddressDomain table lists "langwatch.ai"
    When the rule asks about "eu.langwatch.ai" and its parents
    Then the read answers "langwatch.ai"
    And asking about "notlangwatch.ai" answers none

  @unit
  Scenario: An invitation to a plus address off the allowlist is refused when sent
    When an organization admin invites "kim+2@mailbox.example"
    Then it is refused with "invite_plus_address_refused" naming "mailbox.example"
    And no invitation is written

  @unit
  Scenario: A paid-seat invitation to a plus address off the allowlist is refused
    When an admin buys a seat for "kim+2@mailbox.example"
    Then it is refused with "invite_plus_address_refused"
    And no payment-pending invitation is written

  @unit
  Scenario: An invitation to an allowlisted plus address is sent
    Given "acme-labs.example" is allowlisted
    When an organization admin invites "kim+2@acme-labs.example"
    Then the invitation is written

  @unit
  Scenario: An invitation to a plus address off the allowlist is refused even when it has an account
    Given "kim+2@mailbox.example" already has an account
    When an organization admin invites "kim+2@mailbox.example" and "lee+2@mailbox.example"
    Then each is refused with "invite_plus_address_refused" naming "mailbox.example"
    And the answer depends on the domain alone, not on whether an account exists

  @integration
  Scenario: The allowlist read declares its platform permission
    Then reading the allowlist declares "ops:view" at the platform
    And organization serves no procedure that changes the list

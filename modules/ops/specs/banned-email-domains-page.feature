Feature: The Ops page for banned sign-up email domains
  A platform operator lists, bans and unbans sign-up email domains on "Banned email domains",
  beside Operators. The page calls the organization module's procedures; ops owns no table.
  ADR-210.

  @integration
  Scenario: The page says no domain is banned yet
    Given no domain is banned
    When an operator opens Banned email domains
    Then it says no domain is banned
    And it names what is always refused in code

  @integration
  Scenario: An operator bans a domain with a reason and sees it listed
    When an operator enters "spam-one.example" with the reason "Sign-up wave" and bans it
    Then the table lists "spam-one.example" with the reason, who banned it, when and "Ops screen"
    And the form is cleared

  @integration
  Scenario: A refused ban shows its reason under the form
    When the server refuses a ban with "banned_email_domain_bare_suffix", "banned_email_domain_duplicate" or "banned_email_domain_invalid"
    Then the form shows the refusal inline and keeps what was typed

  @integration
  Scenario: An operator unbans a domain after confirming
    Given "spam-one.example" is banned
    When an operator chooses Unban on its row
    Then a confirmation says people on that domain and its subdomains can sign up again
    And only after confirming is the domain unbanned

  @integration
  Scenario: A ban an agent made reads as approved through an agent
    Given an agent banned "spam-two.example" after Olivia approved it
    Then its row reads "Agent, approved" under Via

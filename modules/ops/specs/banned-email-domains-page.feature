Feature: The Ops page for banned sign-up email domains
  A platform operator lists, bans and unbans sign-up email domains on "Banned email domains",
  beside Operators. The page calls the organization module's procedures; ops owns no table.
  ADR-218.

  @integration
  Scenario: The page says no domain is banned yet
    Given no domain is banned
    When an operator opens Banned email domains
    Then it says no domain is banned
    And it names what code refuses while throwaway addresses are refused

  @integration
  Scenario: An operator bans a domain with a reason and sees it listed
    When an operator enters "spam-one.example" with the reason "Sign-up wave" and bans it
    Then the table lists "spam-one.example" with the reason, who banned it, when and "Ops screen"
    And the form is cleared

  @integration
  Scenario: A confirmed ban or unban shows without another read
    Given the list was read once
    When an operator bans "spam-two.example" and unbans "spam-one.example"
    Then the table shows the server's answer to each write
    And the page does not read the list again

  @integration
  Scenario: A list read that was already running does not hide a confirmed ban
    Given a read of the list started before the operator banned "spam-two.example"
    When the ban is confirmed and that older read finishes afterwards
    Then the table still lists "spam-two.example"

  @integration
  Scenario: A refused ban shows its reason under the form
    When the server refuses a ban with "banned_email_domain_bare_suffix", "banned_email_domain_duplicate", "banned_email_domain_invalid" or "banned_email_domain_mail_provider"
    Then the form shows the refusal inline and keeps what was typed

  @integration
  Scenario: Editing the form clears the last refusal
    Given the server refused a ban of "com"
    When the operator edits the domain
    Then the refusal is cleared and what was typed is kept

  @integration
  Scenario: The ban form is read-only while a ban runs
    Given an operator has asked to ban "spam-one.example"
    When the ban is still running
    Then the domain and reason fields are read-only
    And a ban that succeeds can only clear what was submitted

  @integration
  Scenario: An operator unbans a domain after confirming
    Given "spam-one.example" is banned
    When an operator chooses Unban on its row
    Then a confirmation says people on that domain and its subdomains can sign up again
    And that a banned parent domain or another sign-up rule may still refuse them
    And only after confirming is the domain unbanned

  @integration
  Scenario: A refused unban says so and keeps the row
    Given "spam-one.example" is banned
    And the server refuses to unban it
    When an operator confirms Unban on its row
    Then the refusal is raised as an error notice
    And the confirmation stays open and the row stays listed

  @integration
  Scenario: A list that cannot be read offers to try again
    Given the banned domains cannot be read
    When an operator opens Banned email domains
    Then it says the banned domains could not be loaded, with Try again
    And choosing Try again reads the list again

  @integration
  Scenario: A ban an agent made reads as approved through an agent
    Given an agent banned "spam-two.example" after Olivia approved it
    Then its row reads "Agent, approved" under Via

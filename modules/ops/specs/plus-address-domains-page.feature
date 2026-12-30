Feature: The Ops section for domains whose plus addresses may share an inbox
  A platform operator lists, allows and removes the domains whose plus addresses may share an
  inbox in "Allowed plus-address domains", a section of the Banned email domains page. Each change is
  signed with the operator's passkey through the ops module's door; the list comes from the
  organization module's read. ops owns no table. ADR-221.

  @integration
  Scenario: The section lists each allowed domain with who allowed it, when and how
    Given "langwatch.ai" was allowlisted by the migration and "acme-labs.example" by an agent Olivia approved
    When an operator opens Banned email domains
    Then "Allowed plus-address domains" lists "langwatch.ai" with "Migration" under Via
    And "acme-labs.example" with Olivia, the time and "Agent, approved"

  @integration
  Scenario: The section says no domain allows plus addresses yet
    Given no domain is allowlisted
    When an operator opens Banned email domains
    Then the section says no domain allows plus addresses

  @integration
  Scenario: An operator allows a domain by signing with a passkey
    When an operator enters "acme-labs.example" with the reason "Team testing" and chooses Allow domain
    Then the browser asks for a passkey over exactly that change
    And once signed the table lists "acme-labs.example" and the form is cleared

  @integration
  Scenario: An operator removes a domain after confirming and signing
    Given "acme-labs.example" is allowlisted
    When an operator chooses Remove on its row
    Then a confirmation says plus addresses on that domain and its subdomains can no longer share an inbox
    And only after confirming and signing with a passkey is the domain removed

  @integration
  Scenario: A cancelled or refused passkey changes nothing and says so
    When an operator chooses Allow domain and cancels the passkey prompt
    Then the form keeps what was typed and shows that nothing was changed

  @integration
  Scenario: A refused change shows its reason under the form
    When the server refuses an allow with "plus_address_domain_invalid", "plus_address_domain_bare_suffix", "plus_address_domain_mail_provider" or "plus_address_domain_duplicate"
    Then the form shows the refusal inline and keeps what was typed

  @integration
  Scenario: An unlicensed self-hosted installation says the rule is not enforced
    Given the installation is self-hosted with no licence
    When an operator opens Banned email domains
    Then the section says a self-hosted installation needs an enterprise licence and the setting
    And the list can still be changed

  @integration
  Scenario: A list that cannot be read offers to try again
    Given the allowlist cannot be read
    When an operator opens Banned email domains
    Then the section says the allowed domains could not be loaded, with Try again

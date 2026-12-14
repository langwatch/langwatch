Feature: Sign-up refuses domains a platform operator banned
  As a platform operator stopping a wave of abusive sign-ups
  I want to ban an email domain at runtime, without a code change or a deploy
  So that new accounts from that domain are refused within minutes

  # ADR-218. The organization module owns the BannedEmailDomain table and the
  # sign-up policy reads it. A listed domain bans itself and every subdomain.
  # The order of the check: a domain in SIGN_UP_ALLOWED_DOMAINS is the
  # installation's own choice; then the code floor (reserved names and the
  # generated throwaway list); then the table. A table match is refused as
  # "disposable_email", with the same message as a throwaway domain, whatever
  # SIGN_UP_DISPOSABLE_EMAILS says. Like a throwaway domain, an invited
  # address and an address in ADMIN_EMAILS are still admitted. A ban stops new
  # sign-ups only; an existing account is never asked (ADR-209 suspends one).

  @unit
  Scenario: A new address on a banned domain is refused as a disposable address
    Given an operator banned "spam-one.example"
    When "sam@spam-one.example" signs up
    Then the sign-up is refused as a disposable address
    And the policy names the reason "banned_domain", so the #new-signups card can call it banned

  @unit
  Scenario: A subdomain of a banned domain is refused and a look-alike is admitted
    Given an operator banned "spam-one.example"
    When "Sam@MX.Spam-One.example" signs up
    Then the sign-up is refused as a disposable address
    But "sam@notspam-one.example" is admitted

  @unit
  Scenario: A banned domain is refused when the installation allows disposable addresses
    Given SIGN_UP_DISPOSABLE_EMAILS is "allow"
    And an operator banned "spam-one.example"
    When "sam@spam-one.example" signs up
    Then the sign-up is refused as a disposable address

  @unit
  Scenario: Open sign-up reads the banned domains once for a permanent address
    Given SIGN_UP_MODE is "open" and no allowed domains are set
    When "sam@acme.io" signs up
    Then the sign-up policy reads the banned domains once, by the domain and its parents
    And the account can be created

  @unit
  Scenario: A sign-up fails as an unknown error when the banned domains cannot be read
    Given the banned domain list cannot be read
    When "sam@acme.io" signs up
    Then no account can be created
    And the failure is an unknown error with its trace, not a refusal of the address

  @unit
  Scenario: An invited address on a banned domain is admitted
    Given an operator banned "spam-one.example"
    And "contractor@spam-one.example" holds a pending invitation to an organization
    When "contractor@spam-one.example" signs up
    Then the account can be created

  @unit
  Scenario: A banned domain listed in SIGN_UP_ALLOWED_DOMAINS is admitted
    Given SIGN_UP_ALLOWED_DOMAINS lists "spam-one.example"
    And an operator banned "spam-one.example"
    When "sam@spam-one.example" signs up
    Then the account can be created

  @unit
  Scenario: An unbanned domain is admitted again
    Given an operator banned "spam-one.example" and then unbanned it
    When "sam@spam-one.example" signs up
    Then the account can be created

  @unit
  Scenario: An exempt address still signs up when the banned domains cannot be read
    Given the banned domain list cannot be read
    When "ops@acme.io", listed in ADMIN_EMAILS, or "contractor@acme.io", holding an invitation, signs up
    Then the account can be created, as when the list is readable

  @unit
  Scenario: A ban typed in full-width letters refuses the ASCII address
    Given an operator banned "ｓｐａｍ-two.example", stored as "spam-two.example"
    When "sam@spam-two.example" signs up
    Then the sign-up is refused as a disposable address

  @unit
  Scenario: A Unicode address is matched against its domain's ASCII form
    Given an operator banned "bücher.example", stored as "xn--bcher-kva.example"
    When "sam@mail.Bücher.example" signs up
    Then the sign-up is refused as a disposable address

  @integration
  Scenario: The banned domain read finds a domain by any of its parents
    Given the BannedEmailDomain table lists "spam-one.example"
    When the policy asks about "mx.spam-one.example" and its parents
    Then the read answers "spam-one.example"
    And asking about "notspam-one.example" answers none

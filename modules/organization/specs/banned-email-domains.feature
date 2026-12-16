Feature: Platform operators keep the list of banned sign-up email domains
  The organization module owns the BannedEmailDomain table (ADR-218). A platform operator lists,
  bans and unbans domains through three OrganizationApi operations; each refusal is a coded
  HandledError. The tRPC procedures declare their permission at the platform and leave the
  generic audit row; no handler writes audit by hand.

  @unit
  Scenario: An operator bans a domain with a reason and it is listed with who and when
    When operator Olivia bans "spam-one.example" with the reason "Sign-up wave"
    Then the list shows "spam-one.example" with the reason, Olivia as the operator, the time and "ops" as the way it came

  @unit
  Scenario: A domain is stored lowercase without a leading at sign, dot or trailing dot
    When an operator bans " @Spam-One.EXAMPLE. "
    Then "spam-one.example" is banned

  @unit
  Scenario: A Unicode domain is stored and matched in its ASCII form
    When an operator bans "Bücher.example"
    Then "xn--bcher-kva.example" is banned

  @unit
  Scenario: A malformed domain is refused
    When an operator bans "not a domain", "spam_one.example", "-spam.example" or a domain longer than 253 characters
    Then it is refused with "banned_email_domain_invalid"
    And nothing is banned

  @unit
  Scenario: A bare suffix is refused
    When an operator bans "com" or "example"
    Then it is refused with "banned_email_domain_bare_suffix"

  @unit
  Scenario: A common public suffix is refused
    When an operator bans "co.uk" or "com.au"
    Then it is refused with "banned_email_domain_bare_suffix"
    But "spam-one.co.uk" is a domain that can be banned

  @unit
  Scenario: A consumer mail provider is refused
    When an operator bans "gmail.com", "outlook.com" or "icloud.com"
    Then it is refused with "banned_email_domain_mail_provider"
    But "spam-gmail.com" is a domain that can be banned

  @unit
  Scenario: A domain already banned is refused
    Given "spam-one.example" is banned
    When an operator bans "SPAM-ONE.example"
    Then it is refused with "banned_email_domain_duplicate"

  @unit
  Scenario: An operator unbans a domain
    Given "spam-one.example" is banned
    When an operator unbans it
    Then the list no longer shows it

  @unit
  Scenario: A banned domain a later rule refuses can still be unbanned
    Given "gmail.com" was banned before consumer mail providers were refused
    When an operator unbans "Gmail.com"
    Then the list no longer shows it

  @unit
  Scenario: Unbanning a domain that is not banned is refused
    When an operator unbans "never-banned.example"
    Then it is refused with "banned_email_domain_not_found"

  @unit
  Scenario: An agent's ban records the operator who approved it and the request
    When the agent of operator Olivia bans "spam-two.example" under staff access request "req_1"
    Then the list shows "spam-two.example" with Olivia as the operator and "agent" as the way it came

  @unit
  Scenario: An agent's ban skips a domain listed meanwhile and bans the rest
    Given "a.example" was banned in Ops after the agent's approval
    When the agent bans "a.example" and "b.example", skipping listed domains
    Then only "b.example" is written, under the agent
    And the answer names the one it wrote

  @unit
  Scenario: A ban that cannot read its operator's email writes nothing
    Given the operator's email cannot be read
    When the agent of operator Olivia bans "spam-one.example"
    Then the ban is refused before anything is written
    And no answer ever reports a failure for a ban that was written

  @integration
  Scenario: The banned domain procedures declare their platform permission
    Then listing banned domains declares "ops:view" at the platform
    And banning and unbanning declare "ops:manage" at the platform
    And no procedure is exempt from the generic audit row


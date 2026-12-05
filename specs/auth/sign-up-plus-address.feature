Feature: Plus-addressed sign-ups need an allowlisted domain
  As the operator of LangWatch Cloud or a licensed self-hosted installation
  I want a new account with a plus address to need an allowlisted domain
  So that each mailbox maps to one account unless its domain is allowed

  # ADR-221. A plus address holds a "+" in its local part: "sam+test@acme.example".
  # The organization module owns the PlusAddressDomain allowlist and the one rule
  # every account-creation path and every invitation asks. A listed domain allows
  # itself and every subdomain; matching is lowercase, in the domain's ASCII form.
  # The rule applies where licensing's platform gate answers yes: always on Cloud,
  # and on a self-hosted installation with a valid licence. langwatch.ai is
  # allowlisted by the migration that creates the table. Only an exact address in
  # ADMIN_EMAILS passes it; a domain in SIGN_UP_ALLOWED_DOMAINS counts as allowed.
  # Existing accounts are never asked.

  Background:
    Given the installation is LangWatch Cloud

  @unit
  Scenario: A plus address on a domain off the allowlist is refused on the default installation
    Given SIGN_UP_MODE is "open" and no allowed domains are set
    When "sam+trial@mailbox.example" signs up
    Then the sign-up is refused as a plus address

  @unit
  Scenario: A plain address does not read the allowlist
    When "sam@mailbox.example" signs up
    Then the plus-address rule admits it without reading the allowlist

  @unit
  Scenario: A plus address on an allowlisted domain is admitted
    Given "acme-labs.example" is allowlisted
    When "sam+qa@acme-labs.example" signs up
    Then the account can be created

  @unit
  Scenario: A subdomain of an allowlisted domain is admitted and a look-alike is refused
    Given "langwatch.ai" is allowlisted
    When "sam+qa@eu.langwatch.ai" signs up
    Then the account can be created
    But "sam+qa@notlangwatch.ai" is refused as a plus address

  @unit
  Scenario: The allowlist match ignores case
    Given "langwatch.ai" is allowlisted
    When "Sam+QA@LangWatch.AI" signs up
    Then the account can be created

  @unit
  Scenario: A pending invitation does not admit a plus address off the allowlist
    Given "kim+2@mailbox.example" holds a pending invitation to an organization
    When "kim+2@mailbox.example" signs up
    Then the sign-up is refused as a plus address

  @unit
  Scenario: An exact address in ADMIN_EMAILS is admitted
    Given ADMIN_EMAILS lists "owner+root@acme.example"
    When "owner+root@acme.example" signs up
    Then the account can be created

  @unit
  Scenario: A domain in SIGN_UP_ALLOWED_DOMAINS counts as allowlisted
    Given SIGN_UP_ALLOWED_DOMAINS lists "acme.example"
    When "sam+qa@acme.example" signs up
    Then the account can be created

  @unit
  Scenario: A Unicode domain in SIGN_UP_ALLOWED_DOMAINS counts as allowlisted in its ASCII form
    Given SIGN_UP_ALLOWED_DOMAINS lists "bücher.example"
    When "reader+tag@xn--bcher-kva.example" or "reader+tag@bücher.example" signs up
    Then the account can be created

  @unit
  Scenario: A sign-up fails as an unknown error when the allowlist cannot be read
    Given the allowlist cannot be read
    When "sam+trial@acme.example" signs up
    Then no account can be created
    And the failure is an unknown error with its trace, not a refusal of the address

  @unit
  Scenario: A sign-up fails as an unknown error when the licence cannot be checked
    Given the installation is self-hosted and its licence cannot be checked
    When "sam+trial@mailbox.example" signs up
    Then no account can be created
    And a plain address "sam@mailbox.example" is admitted without asking

  @unit
  Scenario: An unlicensed self-hosted installation admits plus addresses as before
    Given the installation is self-hosted with no licence
    When "sam+trial@mailbox.example" signs up
    Then the account can be created

  @unit
  Scenario: A licensed self-hosted installation refuses a plus address off the allowlist
    Given the installation is self-hosted with a valid licence
    When "sam+trial@mailbox.example" signs up
    Then the sign-up is refused as a plus address

  @unit
  Scenario: The refusal reads like the throwaway refusal
    When a sign-up is refused as a plus address
    Then the handled error is "auth_sign_up_plus_address" with status 403
    And the presentation registry titles it "Please use your email address without the +tag"
    And it is a sign-up refusal code the sign-in screens show with "Use a different email"

  @unit
  Scenario: A first sign-in through an identity provider refuses a plus address
    When "dev+ops@acme.example" signs in for the first time with a social or SSO provider
    Then Better Auth's user-create hook refuses it with "auth_sign_up_plus_address"

  @unit
  Scenario: A company SSO connection does not admit a plus address off the allowlist
    Given an SSO connection governs "acme.example"
    When "dev+ops@acme.example" signs in through it for the first time
    Then the account is refused with "auth_sign_up_plus_address"
    But "dev@acme.example" is admitted by the connection as before

  @unit
  Scenario: The sign-up form refuses a plus address before writing the account
    When "sam+trial@mailbox.example" registers with a password
    Then credential registration is refused with "auth_sign_up_plus_address"
    And no account is written

  @unit
  Scenario: The sign-up verification link is not sent to a plus address
    When "sam+trial@mailbox.example" asks for a sign-up verification link
    Then it is refused with "auth_sign_up_plus_address" and no link is sent

  @unit
  Scenario: Enrolment refuses a plus address before offering a sign-in method
    When the front door enrols "sam+trial@mailbox.example" as a new account
    Then it is refused with "auth_sign_up_plus_address"

  @unit
  Scenario: A passkey sign-up refuses a plus address
    When "sam+trial@mailbox.example" signs up with a passkey
    Then the passkey door refuses it with "auth_sign_up_plus_address"

  @unit
  Scenario: SCIM provisioning refuses a plus address before minting the user
    When a directory pushes the new user "bot+7@acme.example"
    Then SCIM answers 400 naming the plus-address refusal
    And no user is created

  @unit
  Scenario: SCIM provisioning admits an exact address in ADMIN_EMAILS
    Given ADMIN_EMAILS lists "owner+root@acme.example"
    When a directory pushes the new user "owner+root@acme.example"
    Then organization's check admits it, as sign-up does
    And another plus address on "acme.example" is still refused

  @unit
  Scenario: An existing account with a plus address keeps signing in
    Given "sam+old@mailbox.example" already has an account
    When the front door decides how they continue
    Then it answers that the account exists without asking the sign-up policy

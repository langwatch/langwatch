Feature: One account per inbox
  As the operator of LangWatch Cloud, or of a licensed self-hosted installation that opts in
  I want a new account refused when an existing account already holds the same inbox
  So that every spelling of one inbox maps to one account

  # ADR-221. The inbox is the address lowercased with its name cut at the first "+". On
  # gmail.com and googlemail.com the dots in the name are dropped too and the domain is
  # gmail.com: "j.ohn+x@googlemail.com" and "john@gmail.com" are one inbox. Elsewhere a dot
  # is part of the name. A plus address on a free inbox is admitted. On Cloud the rule always
  # applies; a self-hosted installation opts in with SIGN_UP_RESTRICT_EMAIL_ALIASES=true and a
  # valid licence. The allowlist Ops manage, SIGN_UP_ALLOWED_DOMAINS and an exact ADMIN_EMAILS
  # address are exempt. Before the address is proven nothing says an inbox has an account
  # (ADR-117). Invitations and SCIM never ask. Existing accounts are never asked.

  Background:
    Given the installation is LangWatch Cloud

  @unit
  Scenario: A plus address whose inbox already has an account is refused
    Given an account exists for "sam@mailbox.example"
    When "sam+trial@mailbox.example" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: A plus address on a free inbox is admitted
    When "sam+trial@mailbox.example" signs up
    Then the sign-up is admitted

  @unit
  Scenario: A plain address whose inbox a plus address already holds is refused
    Given an account exists for "sam+old@mailbox.example"
    When "sam@mailbox.example" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: A second plus tag on the same inbox is refused
    Given an account exists for "sam+a@mailbox.example"
    When "sam+b@mailbox.example" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: Gmail dots, capitals and googlemail.com are the same inbox
    Given an account exists for "john@gmail.com"
    When "J.ohn@googlemail.com" or "j.o.hn+x@gmail.com" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: A dot stays part of the name off Gmail
    Given an account exists for "john@outlook.example"
    When "j.ohn@outlook.example" signs up
    Then the sign-up is admitted

  @unit
  Scenario: An allowlisted domain lets plus addresses share an inbox
    Given "acme-labs.example" is allowlisted
    And an account exists for "sam@acme-labs.example"
    When "sam+qa@acme-labs.example" signs up
    Then the sign-up is admitted without looking the inbox up

  @unit
  Scenario: A subdomain of an allowlisted domain is exempt and a look-alike is not
    Given "langwatch.ai" is allowlisted
    And accounts exist for "sam@eu.langwatch.ai" and "sam@notlangwatch.ai"
    When "sam+qa@eu.langwatch.ai" signs up
    Then the sign-up is admitted
    But "sam+qa@notlangwatch.ai" is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: A domain in SIGN_UP_ALLOWED_DOMAINS is exempt, in its ASCII form too
    Given SIGN_UP_ALLOWED_DOMAINS lists "bücher.example"
    And an account exists for "reader@xn--bcher-kva.example"
    When "reader+tag@bücher.example" signs up
    Then the sign-up is admitted

  @unit
  Scenario: An exact address in ADMIN_EMAILS is admitted
    Given ADMIN_EMAILS lists "owner+root@acme.example"
    And an account exists for "owner@acme.example"
    When "owner+root@acme.example" signs up
    Then the sign-up is admitted

  @unit
  Scenario: A sign-up fails as an unknown error when the inbox cannot be looked up
    Given the account lookup fails
    When "sam+trial@mailbox.example" signs up
    Then no account can be created
    And the failure is an unknown error with its trace, never an admission

  @unit
  Scenario: A self-hosted installation admits a taken inbox by default, even with a licence
    Given the installation is self-hosted with a valid licence
    And SIGN_UP_RESTRICT_EMAIL_ALIASES is not set
    And an account exists for "john@gmail.com"
    When "j.ohn@gmail.com" signs up
    Then the sign-up is admitted without asking the licence or looking the inbox up

  @unit
  Scenario: A licensed self-hosted installation that opts in refuses a taken inbox
    Given the installation is self-hosted with a valid licence
    And SIGN_UP_RESTRICT_EMAIL_ALIASES is "true"
    And an account exists for "john@gmail.com"
    When "j.ohn@gmail.com" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: An unlicensed installation that opts in admits a taken inbox
    Given the installation is self-hosted with no licence
    And SIGN_UP_RESTRICT_EMAIL_ALIASES is "true"
    And an account exists for "john@gmail.com"
    When "j.ohn@gmail.com" signs up
    Then the sign-up is admitted without looking the inbox up

  @unit
  Scenario: A sign-up fails as an unknown error when an opted-in licence cannot be checked
    Given the installation is self-hosted with SIGN_UP_RESTRICT_EMAIL_ALIASES=true
    And its licence cannot be checked
    When "sam+trial@mailbox.example" signs up
    Then no account can be created

  @unit
  Scenario: Cloud applies the rule without the setting and reads no licence
    Given SIGN_UP_RESTRICT_EMAIL_ALIASES is not set
    And an account exists for "john@gmail.com"
    When "j.ohn@gmail.com" signs up
    Then the sign-up is refused with "auth_sign_up_inbox_taken"
    And the licence is not asked

  @unit
  Scenario: Asking for a sign-up link on a taken inbox says nothing new
    Given the installation sends email
    And an account exists for "sam@mailbox.example"
    When "sam+trial@mailbox.example" asks for a sign-up link
    Then the answer is the same "sent" a new address gets, and no sign-up token is written
    And "sam@mailbox.example" is mailed the existing "You already have a LangWatch account" email

  @unit
  Scenario: Every spelling of one inbox spends the same hourly sign-up link budget
    When "j.ohn@gmail.com" and "john+x@googlemail.com" ask for sign-up links
    Then both spend the budget of the inbox "john@gmail.com"

  @unit
  Scenario: The refusal says the inbox already has an account
    When a sign-up is refused for a taken inbox
    Then the handled error is "auth_sign_up_inbox_taken" with status 403
    And the presentation registry titles it "This inbox already has an account"
    And it is a sign-up refusal code the sign-in screens show with "Use a different email"

  @unit
  Scenario: A first sign-in through an identity provider refuses a taken inbox
    Given an account exists for "dev@acme.example"
    When "dev+ops@acme.example" signs in for the first time with a social or SSO provider
    Then Better Auth's user-create hook refuses it with "auth_sign_up_inbox_taken"
    And the sign-in error page renders that code

  @unit
  Scenario: A company SSO connection does not admit a taken inbox
    Given an SSO connection governs "acme.example"
    And an account exists for "dev@acme.example"
    When "dev+ops@acme.example" signs in through it for the first time
    Then the account is refused with "auth_sign_up_inbox_taken"
    But a free inbox is admitted by the connection as before

  @unit
  Scenario: The sign-up form refuses a taken inbox after the address is proven
    Given an account exists for "sam@mailbox.example"
    When "sam+trial@mailbox.example" registers with a password and a valid proof
    Then credential registration is refused with "auth_sign_up_inbox_taken"
    And no account is written

  @unit
  Scenario: Enrolment refuses a taken inbox before offering a sign-in method
    Given an account exists for "sam@mailbox.example"
    When the front door enrols "sam+trial@mailbox.example" as a new account
    Then it is refused with "auth_sign_up_inbox_taken"

  @unit
  Scenario: A passkey sign-up refuses a taken inbox
    Given an account exists for "sam@mailbox.example"
    When "sam+trial@mailbox.example" signs up with a passkey
    Then the passkey door refuses it with "auth_sign_up_inbox_taken"

  @unit
  Scenario: An invitation to a plus address is sent without looking the inbox up
    Given an account exists for "kim@mailbox.example"
    When an admin invites "kim+2@mailbox.example"
    Then the invitation is written
    And when "kim+2@mailbox.example" signs up, the sign-up rule refuses it as a taken inbox

  @unit
  Scenario: The account that holds an inbox accepts an invitation sent to another spelling of it
    Given "kim@mailbox.example" is signed in with that verified address
    When they open an invitation sent to "kim+2@mailbox.example" or "K.im@googlemail.com" for "kim@gmail.com"
    Then the invitation matches their account, through the identifier of that inbox
    But an invitation to "kimberly@mailbox.example" does not match

  @unit
  Scenario: SCIM provisioning does not ask the inbox rule
    When a directory pushes the new user "bot+7@acme.example"
    Then the user is created without looking the inbox up

  @unit
  Scenario: An existing account keeps signing in
    Given an account exists for "sam+old@mailbox.example"
    When the front door decides how they continue
    Then it answers that the account exists without asking the sign-up policy

  @integration
  Scenario: The account lookup finds an inbox under any stored spelling
    Given accounts stored as "J.Ohn@GMail.com", "anna+old@googlemail.com", "Sam+A@Mailbox.example" and "sam_x@mailbox.example"
    When the inboxes "john@gmail.com", "anna@gmail.com" and "sam@mailbox.example" are looked up
    Then each answers its account
    And "samx@mailbox.example" and "johnny@gmail.com" answer none

  # After the fact (ADR-221 v11). A door's check and the account it then writes are two steps, and
  # SCIM asks nothing, so two accounts can still land on one inbox. Once an account is committed,
  # organization settles its inbox again from user's created fact: the oldest account keeps it, and
  # any account created after it is refused as organization's own fact and deactivated. Operators
  # can reactivate it in Ops. Seed-step (backfilled) facts, existing accounts and, by default, a
  # directory push (SCIM, named by the created fact's actor) are never settled.

  @integration
  Scenario: Two accounts created at the same moment on one inbox leave exactly one active
    Given "sam@mailbox.example" and "sam+trial@mailbox.example" are created at the same moment
    When each created fact is handled, in either order
    Then the older account stays active
    And the newer account is deactivated once

  @integration
  Scenario: An account created on an inbox an older account holds is deactivated
    Given an account exists for "sam@mailbox.example"
    When an account is created for "sam+trial@mailbox.example" by a path that asked no rule
    Then "sam+trial@mailbox.example" is refused and deactivated
    And "sam@mailbox.example" stays active

  @unit
  Scenario: Accounts that shared an inbox before the new one are left alone
    Given accounts exist for "sam@mailbox.example" and "sam+old@mailbox.example"
    When "sam+trial@mailbox.example" is created, then "sam+later@mailbox.example"
    Then "sam+trial@mailbox.example" and "sam+later@mailbox.example" are refused
    And "sam+old@mailbox.example" is not

  @unit
  Scenario: A free inbox, an exempt domain or the self-hosted default changes nothing after the fact
    When an account is created alone on its inbox, on an exempt domain, or on a self-hosted default
    Then no refusal is recorded and no account is deactivated

  @unit
  Scenario: An exact ADMIN_EMAILS address is never deactivated after the fact
    Given "sam+ops@mailbox.example" is in ADMIN_EMAILS
    When it shares an inbox with an older or a newer account
    Then it is never refused

  @unit
  Scenario: A failed lookup after the fact is retried, never taken as a free inbox
    Given the account lookup is unavailable
    When a created fact is handled
    Then the handling fails and the fact is delivered again

  @unit
  Scenario: The refusal names accounts by id and the domain, never an address
    When "sam+trial@mailbox.example" is refused after the fact
    Then the recorded fact carries the refused account's id, the older account's id and "mailbox.example"
    And no address appears in it

  @integration
  Scenario: A deactivation user refuses is retired, never retried without end
    Given the newer account on an inbox is the installation's last active platform operator
    When organization asks user to deactivate it
    Then the deactivation is retired after its bounded attempts and logged
    And the account stays active

  @unit
  Scenario: A directory-provisioned account on a taken inbox stays active
    Given an account exists for "sam@acme.example"
    When a directory pushes "sam+svc@acme.example" through SCIM
    Then user's created fact names SCIM's system actor, and the account records SCIM as its creator
    And no refusal is recorded and "sam+svc@acme.example" stays active
    And it stays active even when "sam@acme.example"'s created fact is handled after the push
    But an account another person created there is still deactivated

  @unit
  Scenario: A refused account an operator reactivated stays active
    Given "sam+trial@mailbox.example" was refused and deactivated
    When an operator reactivates it and the created facts are handled again
    Then it stays active

  @unit
  Scenario: A replayed created fact changes nothing
    Given "sam+trial@mailbox.example" was refused and deactivated
    When its created fact, and the older account's, are handled again
    Then one refusal reads back and the account was deactivated once

  @unit
  Scenario: A backfilled created fact settles nothing
    When the seed step records a created fact for an older account
    Then no job is minted for it, and a stale job for it refuses nothing

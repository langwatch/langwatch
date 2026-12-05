Feature: A Gmail mailbox has one account, whatever its spelling
  As the operator of LangWatch Cloud or a licensed self-hosted installation
  I want a new Gmail account refused when an existing account already holds its mailbox
  So that each mailbox maps to one account

  # ADR-221 decision 10. Gmail ignores dots and case in the name and serves googlemail.com as
  # gmail.com: "j.ohn@gmail.com", "John@googlemail.com" and "john@gmail.com" reach one inbox.
  # The mailbox is the name lowercased, cut at the first "+", with its dots removed, at
  # gmail.com. Only gmail.com and googlemail.com: on every other domain a dot is part of the
  # name. The same rule service as plus addresses answers it, after the plus check, at every
  # sign-up door, with the same licence gate. Existing accounts are never asked. Nothing says
  # whether a mailbox has an account before the address is proven (ADR-117): the sign-up link
  # request mails the holding account's own address, the same inbox; invitations and SCIM never
  # ask the Gmail rule, and the doors refuse the account after proof.

  Background:
    Given the installation is LangWatch Cloud
    And an account exists for "john@gmail.com"

  @unit
  Scenario: A Gmail address that differs from an existing account only by dots is refused
    When "j.ohn@gmail.com" signs up
    Then the sign-up is refused with "auth_sign_up_gmail_alias"

  @unit
  Scenario: googlemail.com and capital letters are the same Gmail mailbox
    When "John@googlemail.com" signs up
    Then the sign-up is refused with "auth_sign_up_gmail_alias"

  @unit
  Scenario: An existing plus-tagged Gmail account holds its mailbox
    Given an account exists for "anna+old@gmail.com"
    When "an.na@gmail.com" signs up
    Then the sign-up is refused with "auth_sign_up_gmail_alias"

  @unit
  Scenario: Asking for a sign-up link on a Gmail spelling of an existing mailbox says nothing new
    Given the installation sends email
    When "j.ohn@gmail.com" asks for a sign-up link
    Then the answer is the same "sent" a new address gets, and no sign-up token is written
    And "john@gmail.com" is mailed the existing "You already have a LangWatch account" email

  @unit
  Scenario: A Gmail mailbox no account holds is admitted
    When "john.smith@gmail.com" signs up
    Then the sign-up is admitted

  @unit
  Scenario: A dot stays part of the name off Gmail
    Given an account exists for "john@outlook.example"
    When "j.ohn@outlook.example" signs up
    Then the sign-up is admitted and no Gmail lookup is made

  @unit
  Scenario: The exact address of an existing account keeps signing in
    When "john@gmail.com" signs in
    Then the account is answered as existing and the rule is not asked

  @unit
  Scenario: An unlicensed self-hosted installation admits a Gmail spelling as before
    Given the installation is self-hosted with no licence
    When "j.ohn@gmail.com" signs up
    Then the sign-up is admitted

  @unit
  Scenario: A sign-up fails as an unknown error when the Gmail lookup cannot be read
    Given the account lookup fails
    When "j.ohn@gmail.com" signs up
    Then the sign-up fails as an unknown error, never as admitted

  @unit
  Scenario: The Gmail refusal reads like the throwaway refusal
    When "j.ohn@gmail.com" is refused
    Then the code is "auth_sign_up_gmail_alias" with status 403
    And the presentation registry titles it "This Gmail address already has an account"
    And the sign-in screens treat it as a sign-up refusal

  @unit
  Scenario: Every sign-up door refuses a Gmail spelling of an existing mailbox
    When "j.ohn@gmail.com" arrives through a first sign-in with an identity provider
    Then the sign-in error page renders "auth_sign_up_gmail_alias"

  @unit
  Scenario: SCIM provisioning does not ask the Gmail rule
    When a directory pushes the new user "j.ohn@gmail.com"
    Then organization's check answers by the plus tag and its domain alone
    And no account is looked up by its Gmail mailbox

  @unit
  Scenario: An invitation to a Gmail spelling is sent; the account is refused at sign-up after proof
    When an admin invites "j.ohn@gmail.com"
    Then the invitation is written without looking the mailbox up
    And when "j.ohn@gmail.com" signs up, the sign-up rule refuses it with "gmail_alias"

  @integration
  Scenario: The account lookup finds a mailbox under any stored spelling
    Given accounts stored as "J.Ohn@GMail.com" and "anna+old@googlemail.com"
    When the mailboxes "john@gmail.com" and "anna@gmail.com" are looked up
    Then each answers its account
    And the mailbox "johnny@gmail.com" answers none

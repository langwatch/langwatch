# ADR-220 decision 6, identity's half: a proof that confirms an unconfirmed account adopts it in
# user's tables, but Better Auth reads the ways into an account identity has taken on from
# identity's tables. Identity retires there what the adoption removed, keeping what the proof
# vouches for, and verifies the proved address only once nothing removed is left: the account is
# confirmed last (ADR-220 v13). Spec of IdentityApi.retireWaysInAfterAdoption.
@identity
Feature: Identity retires the ways in a proof's adoption removed
  As the owner of an address somebody else registered and signed in to
  I want the password and links they set to stop working once my proof adopts the account
  So that confirming my address never leaves a stranger a way in

  @unit
  Scenario: A reset's adoption leaves identity serving only the password it set
    Given an unconfirmed person identity has taken on, holding a password and two provider links
    And a password reset's adoption removed both links from the account rows, leaving the address unconfirmed
    When identity retires the ways in the adoption removed, keeping the password
    Then both links are detached and their carried secrets are gone
    And the password still signs in, its secret untouched
    And the proved address is verified only after both links are detached, and the retirement answers finished

  @unit
  Scenario: A way in only the link not yet written could replace stays until the link is written
    Given an unconfirmed person identity has taken on, whose only verified way in is a password
    And a single sign-on's adoption removed the password from the account rows before its link is written
    When identity retires the ways in the adoption removed, keeping the link not yet written
    Then the password and its secret stay, the address is not verified and the retirement answers unfinished
    And once the link is written, retiring again detaches the password and only then verifies the address

  @unit
  Scenario: A confirmed account's ways in are left as they were
    Given a confirmed person identity has taken on, whose account rows match identity's
    When identity is asked to retire the ways in a proof's adoption removed
    Then nothing is detached and no secret is dropped

  @unit
  Scenario: Retiring twice leaves the same end state
    Given a proof's adoption removed a person's password and a provider link from the account rows
    When identity retires the ways in the adoption removed twice
    Then the second run detaches nothing more and the person stands as after the first

  @unit
  Scenario: A proved address another person holds stops only its own verification
    Given a reset's adoption removed a person's provider link, and another person holds the proved address
    When identity retires the ways in the adoption removed
    Then the link is detached, the address stays unverified and the retirement answers finished

  @integration
  Scenario: On Postgres identity's read serves no pre-proof password or link after an adoption
    Given a signed-in unconfirmed person identity has taken on, with a password and a provider link in its tables
    When user's single sign-on or reset adoption removes them from the account rows and identity retires what it removed
    Then identity's account read serves neither the old password nor the old link
    And it serves the vouching link or the new password, a confirmed person keeps everything, and a second run changes nothing

  @integration
  Scenario: On Postgres an interrupted retirement leaves the account unconfirmed, and the retry finishes it
    Given an unconfirmed person identity has taken on, through identity's own ledger and fold on Postgres
    And a proof's adoption removed their provider link from the account rows and the retirement stopped before detaching it
    When identity's fold re-creates the link's account row and the next proof adopts and retires again
    Then the account's address stayed unconfirmed until then
    And the link is detached, its account row is gone and only then is the address confirmed

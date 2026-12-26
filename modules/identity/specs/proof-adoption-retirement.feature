# ADR-220 decision 6, identity's half: a proof that confirms an unconfirmed account adopts it in
# user's tables, but Better Auth reads the ways into an account identity has taken on from
# identity's tables. Identity retires there what the adoption removed, keeping what the proof
# vouches for. Verifying the proved address confirms the account, so it is the adoption's separate
# last step (ADR-220 v14). Spec of IdentityApi.retireWaysInAfterAdoption and its last step.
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
    And the password still signs in, its secret untouched, and the retirement answers finished
    And the proved address is not verified by the retirement

  @unit
  Scenario: A retirement retires every live link but the kept one, whatever the account rows say
    Given an unconfirmed person identity has taken on, whose provider link's account row a delayed projection re-created
    When identity retires the ways in a proof's adoption removed, with no removed account ids
    Then the provider link is detached all the same

  @unit
  Scenario: A retirement is unfinished while a removed account may still gain a live identifier
    Given an unconfirmed person identity has taken on, and an account the adoption removed that identity has no identifier for yet
    When identity retires the ways in the adoption removed
    Then the retirement answers unfinished, so the account stays unconfirmed for the next proof
    And for a person identity has not taken on, whose rows user removed, it answers finished

  # A retry's adoption removes nothing more, so its removed ids no longer name an account whose
  # identifier is still queued; identity's own credential row for it carries the removal (ADR-220 v14).
  @unit @integration
  Scenario: A removal stays unfinished across retries until its queued identifier is retired
    Given an unconfirmed person identity has taken on, whose removed account left a credential row and no identifier yet
    When a retry retires the ways in naming no removed account
    Then the retirement answers unfinished, so nothing is verified or confirmed
    And once the identifier lands, the next retirement detaches it, drops the credential and answers finished
    And a day-old credential whose account never had an identifier is dropped, and the retirement finishes

  @unit
  Scenario: A retirement is unfinished until the projection shows every detach
    Given an unconfirmed person identity has taken on, holding a provider link the adoption removed
    When identity detaches it and its projection has not shown the detach by the time the wait gives up
    Then the retirement answers unfinished

  @unit
  Scenario: The proved address is verified only as the adoption's last step
    Given an unconfirmed person identity has taken on, whose address identity holds unverified
    When the adoption's last step asks identity to verify the proved address
    Then the address is verified, case aside, and an address the account does not hold is not

  @unit
  Scenario: A way in only the link not yet written could replace stays until the link is written
    Given an unconfirmed person identity has taken on, whose only verified way in is a password
    And a single sign-on's adoption removed the password from the account rows before its link is written
    When identity retires the ways in the adoption removed, keeping the link not yet written
    Then the password and its secret stay, the address is not verified and the retirement answers unfinished
    And once the link is written, retiring again detaches the password, and only the last step verifies the address

  @unit
  Scenario: A confirmed account's ways in are left as they were
    Given a confirmed person identity has taken on
    When identity is asked to retire the ways in a proof's adoption removed, whatever the account rows say
    Then nothing is detached and no secret is dropped

  @unit
  Scenario: Retiring twice leaves the same end state
    Given a proof's adoption removed a person's password and a provider link from the account rows
    When identity retires the ways in the adoption removed twice
    Then the second run detaches nothing more and the person stands as after the first

  @unit
  Scenario: A proved address another person holds stops only its own verification
    Given another person holds the address a proof proved
    When the adoption's last step asks identity to verify it
    Then the address stays unverified and nothing is refused

  @integration
  Scenario: On Postgres identity's read serves no pre-proof password or link after an adoption
    Given a signed-in unconfirmed person identity has taken on, with a password and a provider link in its tables
    When user's single sign-on or reset adoption removes them from the account rows and identity retires what it removed
    Then identity's account read serves neither the old password nor the old link
    And it serves the vouching link or the new password, a confirmed person keeps everything, and a second run changes nothing

  @integration
  Scenario: On Postgres a person's sign-in methods are read oldest first
    Given a person identity has taken on, with an address, a password and a provider link
    When two ways in attached at one moment before all of them are written last
    Then identity reads all of them in the order they were attached, and those two by id

  @integration
  Scenario: On Postgres an interrupted retirement leaves the account unconfirmed, and the retry finishes it
    Given an unconfirmed person identity has taken on, through identity's own ledger and fold on Postgres
    And a proof's adoption removed their provider link from the account rows and the retirement stopped before detaching it
    When identity's fold re-creates the link's account row and the next proof adopts and retires again
    Then the account's address stayed unconfirmed until then
    And the link is detached and its account row is gone before the last step confirms the address

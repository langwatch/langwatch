# ADR-220 decision 6, identity's half: a proof that confirms an unconfirmed account adopts it in
# user's tables, but Better Auth reads the ways into an account identity has taken on from
# identity's tables. Identity retires there what the adoption removed, keeping what the proof
# vouches for. Spec of IdentityApi.retireWaysInAfterAdoption.
@identity
Feature: Identity retires the ways in a proof's adoption removed
  As the owner of an address somebody else registered and signed in to
  I want the password and links they set to stop working once my proof adopts the account
  So that confirming my address never leaves a stranger a way in

  @unit
  Scenario: A reset's adoption leaves identity serving only the password it set
    Given an unconfirmed person identity has taken on, holding a password and two provider links
    And a password reset's adoption removed both links from the account rows and confirmed the address
    When identity retires the ways in the adoption removed, keeping the password
    Then both links are detached and their carried secrets are gone
    And the password still signs in, its secret untouched

  @unit
  Scenario: An SSO link's adoption retires the password before the link is written, never stranding the person
    Given an unconfirmed person identity has taken on, whose only verified way in is a password
    And a single sign-on's adoption removed the password from the account rows and confirmed the address
    When identity retires the ways in the adoption removed, keeping the link not yet written
    Then the proved address is verified first and the password is detached
    And the person holds a verified way back the whole time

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
  Scenario: Identity refuses rather than strand a person, and leaves the pre-proof way untouched
    Given a single sign-on's adoption removed a person's only verified way in
    And the proved address cannot be established because another person holds it
    When identity retires the ways in the adoption removed
    Then it throws the detach guard's refusal and the way in and its secret stay as they were

  @integration
  Scenario: On Postgres identity's read serves no pre-proof password or link after an adoption
    Given a signed-in unconfirmed person identity has taken on, with a password and a provider link in its tables
    When user's single sign-on or reset adoption removes them from the account rows and identity retires what it removed
    Then identity's account read serves neither the old password nor the old link
    And it serves the vouching link or the new password, a confirmed person keeps everything, and a second run changes nothing

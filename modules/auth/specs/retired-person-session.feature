Feature: A browser session answers to its person's standing on every door
  A session is held to one session check, on the app's own door and on Better Auth's
  endpoints alike. Every deactivation and suspension path ends the person's sessions and
  clears the cached copies; a copy it cannot clear is reported, so the path runs again.
  Decision: dev/docs/adr/210-credentials-record-their-lineage-and-stop-with-their-person.md

  @unit @integration
  Scenario: A deactivated person's session reads as nobody while its row still exists
    Given a person with a stored browser session
    And the person has been deactivated
    When the session is read on the app's door
    Then it resolves nobody

  @unit @integration
  Scenario: A Better Auth endpoint is not handed a session the session check refuses
    Given Better Auth still holds a copy of a session
    And the session check refuses that session
    When the browser calls a Better Auth endpoint such as linking a social account
    Then Better Auth receives the request without the session cookie

  @unit
  Scenario: A Better Auth endpoint keeps a session the session check accepts
    Given a live session the session check accepts
    When the browser calls a Better Auth endpoint
    Then Better Auth receives the session cookie unchanged

  @unit
  Scenario: A session check that cannot answer leaves the session off Better Auth's request
    Given the session check fails while reading a presented session
    When the browser calls a Better Auth endpoint
    Then Better Auth receives the request without the session cookie
    And a sign-in on that request still reaches Better Auth

  @unit
  Scenario: Signing out through Better Auth keeps the cookie so its copies go
    Given the session check refuses a session Better Auth still holds
    When the browser signs out through Better Auth
    Then Better Auth receives the session cookie, so it deletes its own copies

  @unit
  Scenario: Ending all of a person's sessions reports a cached copy it could not clear
    Given a person with stored sessions and cached copies
    When all their sessions are ended and the cache refuses the delete
    Then the stored sessions are gone
    And the call fails, so whoever asked runs it again

  @unit @integration
  Scenario: Ending all of a person's sessions clears every cached copy
    Given a person with stored sessions and cached copies
    When all their sessions are ended
    Then no cached copy of their sessions remains

  @unit
  Scenario: Deactivation finishes its revocations and its fact even when a cached copy stays
    Given a person whose cached session copies cannot be cleared
    When the person is deactivated
    Then their CLI tokens are revoked and the deactivation is recorded
    And the deactivation fails, so it runs again

  @unit
  Scenario: A disabled membership's session revocation runs again until the copies are gone
    Given organization has recorded a member as disabled
    And the cache refuses to delete that person's cached sessions
    When auth receives that fact
    Then the delivery fails, so the lane delivers it again

  @unit
  Scenario: A removed member's sessions end, as a disabled member's do
    Given organization has recorded a member as removed, by an administrator or the directory
    When auth receives that fact
    Then every stored session of that person and every cached copy is gone, wherever they sign in, as a disable does

  @unit
  Scenario: An erased person's cached session copies are cleared
    Given identity has recorded a person as erased, so their stored sessions are already gone
    When auth receives that fact
    Then no cached copy of their sessions remains

  @unit @integration
  Scenario: Deactivation puts the person out of standing before it returns
    Given an active person
    When the person is deactivated
    Then authz holds them out of standing before the deactivation returns, with the stored stamp
    And a failure to tell authz is reported after the other steps are attempted

  @integration
  Scenario: A deactivated account is sent no reset link and is answered like an unknown address
    Given a credential account that has been deactivated
    When a reset link is requested for its address
    Then no reset token is stored and no reset email is sent
    And the answer is the same confirmation an unknown address gets

  @integration
  Scenario: A deactivated account cannot complete a reset or get a session from one
    Given a reset link was sent to a credential account
    And the account has since been deactivated
    When the link is submitted with a new password
    Then the reset is refused as an invalid token
    And the old password is kept and no session is opened

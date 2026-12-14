Feature: The digest test send ops function
  digest.send_test is the one ops function that writes: an operator's agent mails one member of
  the approved organization test weekly digests, so the digest can be checked on a real week
  before the release flag reaches that organization. The member must be an active member of the
  approved organization, and the mail goes only to their own account's address. ADR-202,
  amendment 2026-12-10.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: digest.send_test mails test digests to a member of the approved organization
    Given a redeemed "org:support" session on ACME naming "digest.send_test", approved with the name typed
    When the agent calls "digest.send_test" for an ACME member with the "auto", "every-row" and "stats" templates
    Then the digest module is asked for that member's tests in ACME, with Olivia as the approver
    And a "staffAccess.write" row naming the function is in ACME's audit log before the digest is asked
    And it answers the member's user id and each template's outcome, never an address

  @integration
  Scenario: digest.send_test passes on the refusal for anyone who is not a member
    Given a redeemed "org:support" session on ACME naming "digest.send_test"
    When the agent calls it for a person who is not a member of ACME
    Then it is refused with "digest_member_not_found"
    And the trail row records the refusal

  @integration
  Scenario: digest.send_test refuses an input with no member or with an address to mail
    Given a redeemed "org:support" session on ACME naming "digest.send_test"
    When the agent calls it with no member, with an extra field naming an address, or with four templates
    Then each call is refused with "staff_function_bad_input"
    And the digest module is asked nothing and no audit row is written

  @integration
  Scenario: digest.send_test sends nothing when the audit row cannot be written
    Given a redeemed "org:support" session on ACME naming "digest.send_test"
    And ACME's audit log refuses writes
    When the agent calls it for an ACME member
    Then it is refused with "staff_access_audit_unavailable"
    And the digest module is asked nothing

  @integration
  Scenario: digest.send_test is reached only by an org:support approval
    When an agent asks for "org:metadata" or "org:content" on ACME naming "digest.send_test"
    Then each request is refused with "staff_function_scope_mismatch"

  @unit
  Scenario: A write function is reached only by an org:support approval
    Given the function "digest.send_test" is marked as writing
    Then only an "org:support" scope reaches it, never "org:metadata", "org:content", "ops:read" or "ops:lease"

  @integration
  Scenario: digest.send_test mails the member their own week as a test, and records no send
    Given an active member of the organization with a busy week, and the weekly digest flag off
    When a staff session asks the digest module for that member's tests
    Then the member is mailed at their own address, the subject marked as a test
    And no send is recorded, so their Monday digest still goes
    And a member found by address gets one test per distinct template asked

  @integration
  Scenario: digest.send_test refuses anyone who is not an active member of the organization
    Given a person of another organization, an address no account has, and a disabled member
    When a staff session asks the digest module for their tests
    Then each is refused with "digest_member_not_found" and no one is mailed

  @integration
  Scenario: digest.send_test is limited to five calls an hour per organization
    Given five calls for the organization in the hour
    When a sixth is made
    Then it is refused with "digest_member_tests_rate_limited" and nothing more is mailed

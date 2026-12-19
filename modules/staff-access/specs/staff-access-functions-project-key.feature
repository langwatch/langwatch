Feature: The temporary project key ops function
  A staff agent sometimes has to run an SDK experiment in a customer's project, such as an eval
  harness over a dataset that lives only there. The staff session's own key never runs one: an
  experiment's routes ask manage, which the staff bags never hold. project.temporary_api_key
  mints an ownerless key bound to one project of the approved organization, holding only the
  staff project key bag, expiring when the session does and revoked with it. It needs an
  approval holding both "org:support" and "org:content", with the spend tick, and the
  organization's audit log names the staff principal, the approver and the reason before the key
  is minted. ADR-202, amendment 2026-12-19.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: project.temporary_api_key mints a key for one project that expires with the session
    Given a redeemed "org:support" session on ACME naming "project.temporary_api_key", and "org:content", approved with the name typed and the spend tick
    When the agent calls it for "acme-support"
    Then the api-key module is asked for a project key on ACME's project expiring when the session does
    And a "staffAccess.write" row naming the function, Olivia and the reason is in ACME's audit log before the key is minted
    And the key's description names the staff request and the call's trail row
    And the key's id is recorded on the session
    And it answers the token, the key id, the project, the expiry and the project key bag
    And the trail row holds the input, never the token

  @integration
  Scenario: project.temporary_api_key needs org:content as well as org:support
    Given a redeemed "org:support" session on ACME without "org:content", approved with the spend tick
    When the agent calls it for "acme-support"
    Then it is refused 403 with "staff_content_not_approved"
    And no key is minted

  @integration
  Scenario: Revoking the session revokes every project key it minted
    Given a redeemed "org:support" and "org:content" session on ACME that minted two project keys
    When the operator revokes the session
    Then both keys are recorded on the session and both are revoked

  @unit
  Scenario: project.temporary_api_key mints nothing once the session's access ended
    Given a call on an "org:support" and "org:content" session approved to spend
    When the session's access ended before the call, has no end, or ends during the lookups
    Then it is refused with "staff_access_expired"
    And no key is minted

  @unit
  Scenario: project.temporary_api_key retires a key it minted but could not hand over
    Given a call on an "org:support" and "org:content" session approved to spend
    When recording the key on the session fails, or the session's access ends during the mint
    Then the minted key is revoked
    And the call is refused without the token

  @integration
  Scenario: project.temporary_api_key refuses a session not approved to spend
    Given a redeemed "org:support" session on ACME naming "project.temporary_api_key", approved without the spend tick
    When the agent calls it for "acme-support"
    Then it is refused 403 with "staff_spend_not_approved"
    And no key is minted

  @integration
  Scenario: project.temporary_api_key refuses a project of another organization
    Given a redeemed "org:support" session on ACME naming "project.temporary_api_key", approved with the spend tick
    When the agent names a project of Globex
    Then it is refused with "staff_function_not_found"
    And no key is minted

  @unit
  Scenario: project.temporary_api_key mints nothing once the session was revoked during the call
    Given a call on a live "org:support" session approved to spend
    When the session is revoked after the call began and before the mint
    Then it is refused with "staff_access_revoked"
    And no key is minted

  @integration
  Scenario: project.temporary_api_key refuses a member's personal workspace
    Given a redeemed "org:support" session on ACME naming "project.temporary_api_key", approved with the spend tick
    When the agent names a member's personal workspace in ACME
    Then it is refused with "staff_function_not_found"
    And no key is minted

  @integration
  Scenario: project.temporary_api_key is reached only by an org:support approval
    Given a request on ACME with "org:metadata" or "org:content" naming "project.temporary_api_key"
    Then the request is refused with "staff_function_scope_mismatch"

  @integration
  Scenario: The temporary project key is bound to one project and expires within the hour
    Given the api-key module mints a temporary project key on ACME's project
    Then the key is ownerless, system-managed, restricted, hidden from listings and bound to that project only
    And it holds the staff project key bag and nothing else
    And a key that would outlive the hour, a personal workspace or a project outside the organization is refused

  @integration
  Scenario: A customer cannot name a key like the temporary project key
    When a customer creates a key named "LangWatch Support project key"
    Then it is refused with "api_key_reserved_name"

  @unit
  Scenario: The staff project key bag holds no credential, member or settings permission
    Given the staff project key bag
    Then it reads prompts and datasets and runs experiments and evaluations
    And it holds no secrets, virtual key, provider, member, organization or ops permission
    And the only deletes it satisfies are experiments and evaluators, which manage implies

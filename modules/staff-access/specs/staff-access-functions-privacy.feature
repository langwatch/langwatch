Feature: The PII model scope ops functions
  An organization on Strict can name the JSON fields whose values alone reach the PII redaction
  model, and the content categories the model never reads. Support configures it for a customer
  through an approved staff session: privacy.pii_model_scope reads each project's level, fields,
  skipped categories and the tier whose rule sets them; privacy.set_pii_model_scope writes the
  fields, skipped categories and patterns on one existing rule through data privacy;
  privacy.pii_read_around_estimates reads what the patterns would have read and cost per day. The
  write is reached only by an "org:support" approval, and the organization's audit log names the
  staff principal, the approver and the reason before data privacy is asked. ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: privacy.pii_model_scope answers each project's model scope and the rule that sets it
    Given a redeemed "org:metadata" session on ACME naming "privacy.pii_model_scope"
    When the agent calls it with no project, then for one project
    Then data privacy is asked for ACME's projects only, and each answers its level, fields, skipped categories and tier

  @integration
  Scenario: privacy.pii_model_scope refuses a project of another organization whatever the cursor
    Given a redeemed "org:metadata" session on ACME naming "privacy.pii_model_scope"
    When the agent names a project of Globex with a cursor that points past it
    Then it is refused with "project_not_found"

  @integration
  Scenario: privacy.set_pii_model_scope writes the scope through data privacy after the audit row
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope", approved with the name typed
    When the agent sets the fields "user_name" and "counterparty" and skips "system" on ACME's organization rule for "acme-support"
    Then data privacy is asked to write that scope for ACME's project
    And a "staffAccess.write" row naming the function, Olivia and the reason is in ACME's audit log before data privacy is asked
    And it answers the project's scope after the write

  @integration
  Scenario: privacy.set_pii_model_scope sets, keeps and takes away the patterns
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope"
    When the agent gives patterns in count mode, then leaves them out, then gives null
    Then data privacy is asked to set them, to keep them and to take them away
    And a mode other than count and redact is refused with "staff_function_bad_input"

  @integration
  Scenario: privacy.pii_read_around_estimates answers a project's counted days as numbers
    Given a redeemed "org:metadata" session on ACME naming "privacy.pii_read_around_estimates"
    When the agent asks for the last 7 days of "acme-support"
    Then each counted day answers its characters, our expected cost and the customer's price, and no text
    And the days come as a page, oldest first
    And a project of Globex is refused with "project_not_found"

  @integration
  Scenario: privacy.set_pii_model_scope passes on the refusal for a project of another organization
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope"
    When the agent names a project of Globex
    Then it is refused with "project_not_found"
    And the trail row records the refusal

  @integration
  Scenario: privacy.set_pii_model_scope passes on the refusal for a rule below Strict
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope"
    When the agent sets fields on a rule at the Essential level
    Then it is refused with "data_privacy_pii_model_scope_needs_strict"

  @integration
  Scenario: privacy.set_pii_model_scope refuses bad field names before anything is written
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope"
    When the agent calls it with a blank field name, an unknown category, a department tier or an extra field
    Then each call is refused with "staff_function_bad_input"
    And data privacy is asked nothing and no audit row is written

  @integration
  Scenario: privacy.set_pii_model_scope writes nothing when the audit row cannot be written
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_scope"
    And ACME's audit log refuses writes
    When the agent sets a scope
    Then it is refused with "staff_access_audit_unavailable"
    And data privacy is asked nothing

  @integration
  Scenario: privacy.set_pii_model_kept_free marks the approved organization after the audit row
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_kept_free", approved with the name typed
    When the agent keeps ACME free
    Then a "staffAccess.write" row naming the function, Olivia and the reason is in ACME's audit log before data privacy is asked
    And it answers the mark, and whether ACME is on the free list

  @integration
  Scenario: privacy.set_pii_model_kept_free takes no organization of its own
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_model_kept_free"
    When the agent calls it naming another organization, or without the mark
    Then each call is refused with "staff_function_bad_input"
    And data privacy is asked nothing

  @integration
  Scenario: privacy.set_pii_check_terms sets the approved organization's monthly maximum after the audit row
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_check_terms", approved with the name typed
    When the agent keeps ACME's checks free up to 2.35 USD, then sets a maximum of 500 USD, then sets none
    Then data privacy is asked for each on ACME, after a "staffAccess.write" row naming the function, Olivia and the reason
    And each answers the terms, the maximum, this month's use and when paused checks run again

  @integration
  Scenario: privacy.set_pii_check_terms charges the approved organization, with or without an amount
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_check_terms", approved with the name typed
    When the agent charges ACME for its checks, then charges it up to 25 USD a month
    Then data privacy is asked for each on ACME, after a "staffAccess.write" row naming the function, Olivia and the reason
    And each answers that staff set the charge, and since when

  @integration
  Scenario: privacy.set_pii_check_terms refuses an amount that does not go with the kind
    Given a redeemed "org:support" session on ACME naming "privacy.set_pii_check_terms"
    When the agent leaves the amount out, gives zero, gives one with "none", or names an organization
    Then each call is refused with "staff_function_bad_input"
    And data privacy is asked nothing

  @integration
  Scenario: privacy.set_pii_model_scope is reached only by an org:support approval
    When an agent asks for "org:metadata" or "org:content" on ACME naming "privacy.set_pii_model_scope"
    Then each request is refused with "staff_function_scope_mismatch"

  @integration
  Scenario: privacy.set_pii_model_scope cannot run on a request nobody approved
    Given a pending "org:support" request on ACME naming "privacy.set_pii_model_scope" that Olivia has not approved
    When the agent tries to redeem it
    Then it is refused with "request_not_approved"
    And data privacy is asked nothing

Feature: An agent sets one feature flag rule after its operator approves it with a passkey
  An operator's agent may ask to turn one registered product feature flag on or off for one to
  50 named organizations. The request names the flag, the value, the organizations and the
  reason; the operator's passkey signs exactly that, the approval page shows the flag, the value
  and every organization by name, and the approved session runs that one write and ends. The
  flag's other rules are kept. ADR-222, ADR-202, ADR-218.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key

  @unit
  Scenario: A feature flag request names one rule and nothing else
    Given a request body for "platform:feature-flag-rule" naming "release_pii_redaction_model_free" on for ACME and Globex
    Then it is a valid request
    And one without a rule, with no organization, with the same organization twice, with a second scope, with functions or with an organization scope is refused as invalid
    And a request for any other scope naming a rule is refused as invalid

  @unit
  Scenario: A request naming more organizations than the cap is refused before anyone is asked
    Given a request body for "platform:feature-flag-rule" naming 51 organizations
    Then it is refused as invalid

  @unit
  Scenario: The passkey signs the flag, the value and every organization
    Given a pending "platform:feature-flag-rule" request turning "release_pii_redaction_model_free" on for ACME and Globex
    When the approval hash is computed for another flag, the other value, or one organization more or fewer
    Then the hashes differ
    And naming the same organizations in another order gives the same hash

  @unit
  Scenario: The rule is added first and the flag's other rules are kept
    Given a flag with a percentage rule, a rule for Initech, and a rule turning ACME off
    When the rule turning it on for ACME and Globex is merged in
    Then ACME and Globex each have one rule turning it on, first
    And the percentage rule and the Initech rule stay, in their order

  @integration
  Scenario: The approved session writes the rule, keeps the other rules and ends
    Given the flag "release_pii_redaction_model_free" has a rule for Initech
    And Olivia approved turning it on for ACME and Globex with her passkey
    When the agent posts that rule with the session's ops token
    Then the flag holds a rule turning it on for ACME, one for Globex, and the Initech rule
    And the write names Olivia as the last editor
    And the session is ended, with a trail row naming the rule

  @integration
  Scenario: The approval page shows the flag, the value and every organization by name
    Given a pending "platform:feature-flag-rule" request turning "release_pii_redaction_model_free" on for ACME and Globex
    Then Olivia's approval page shows the flag, "on" and both organizations with their names

  @integration
  Scenario: A request naming an unknown flag is refused before approval
    When an agent asks to set "release_no_such_flag" for ACME
    Then the request is refused with "staff_feature_flag_unknown"
    And no approval is asked for

  @integration
  Scenario: A request naming a system flag is refused before approval
    When an agent asks to set "ops_agent_access_enabled" for ACME
    Then the request is refused with "staff_feature_flag_unknown"

  @integration
  Scenario: A request naming an unknown organization is refused before approval
    When an agent asks to set the flag for ACME and "org_missing"
    Then the request is refused with "staff_feature_flag_organization_unknown" naming "org_missing"
    And no approval is asked for

  @integration
  Scenario: A rule that would take the flag past its rule cap is refused
    Given the flag already holds 50 rules
    When an agent asks to set it for ACME
    Then the request is refused with "staff_feature_flag_rules_full"

  @integration
  Scenario: A body naming another rule than the passkey signed is refused
    Given Olivia approved turning the flag on for ACME
    When the agent posts the rule turning it off for ACME, or on for Globex
    Then it is refused with "staff_feature_flag_mismatch"
    And the flag's rules are unchanged and the session stays live

  @integration
  Scenario: An organization gone since approval is refused at write and the approval stays usable
    Given Olivia approved turning the flag on for ACME and Globex
    And Globex was deleted after the approval
    When the agent posts the signed rule
    Then it is refused with "staff_feature_flag_organization_unknown" naming Globex
    And the flag's rules are unchanged and the session stays live

  @integration
  Scenario: A second write on the same session is refused as ended
    Given Olivia approved turning the flag on for ACME and the agent posted it
    When the agent posts the same rule again with the same ops token
    Then it is refused as revoked
    And the flag was written once

  @integration
  Scenario: A request nobody approved cannot be redeemed to write
    Given a pending "platform:feature-flag-rule" request Olivia has not approved
    When the agent tries to redeem it
    Then it is refused with "request_not_approved"
    And the flag's rules are unchanged

  @integration
  Scenario: Only a feature flag session reaches the feature flag route
    Given a redeemed "ops:read" session
    Then the door answers "opsFeatureFlag:update" only to a "platform:feature-flag-rule" session

  @integration
  Scenario: The CLI asks one approval naming the rule and writes it
    When the agent runs "langwatch ops feature-flag-rule release_pii_redaction_model_free --on --org org_acme org_globex --reason 'Free PII model'"
    Then it asks one "platform:feature-flag-rule" approval naming the flag, on and both organizations
    And once approved it posts exactly that rule with the ops token and prints what it wrote

  @integration
  Scenario: The CLI refuses a feature flag rule with no reason, no value or no organization before asking
    When the agent runs "langwatch ops feature-flag-rule" without a reason, without --on or --off, or without --org
    Then it fails with a validation error and asks for no approval

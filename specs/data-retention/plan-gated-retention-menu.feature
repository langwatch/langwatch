Feature: Plan-gated data-retention menu
  As LangWatch
  I let every paid plan choose how long its data is kept
  So that a customer can keep data as briefly as one week, or as long as they pay for

  # Retention length is gated by plan:
  #   - Free      cannot configure retention at all (unchanged).
  #   - Paid      every paid plan gets "7 days", "14 days", "30 days", "60 days",
  #               "90 days", "180 days", "1 year", plus a custom value of one
  #               week or more in whole weeks, up to the plan's maximum.
  #   - Maximum   one year on a paid cloud plan below Enterprise; Enterprise and
  #               self-hosted also get "5 years" and longer custom values.
  # Keep-forever stays a platform-admin capability.
  # The server enforces the rule at the write boundary; the menu only mirrors it.
  # Existing out-of-menu values are grandfathered: never auto-changed or deleted.

  @unit
  Scenario: A paid organization sees the full menu and a custom value
    Given an organization on a paid, non-enterprise plan
    When a manager opens the retention policy editor
    Then the choices are "7 days", "14 days", "30 days", "60 days", "90 days", "180 days" and "1 year"
    And a custom value is available
    And there is no keep-forever option

  @unit
  Scenario: An Enterprise or self-hosted organization can also keep data for 5 years
    Given an organization whose plan may keep data longer than one year
    When a manager opens the retention policy editor
    Then "5 years" follows "1 year" in the choices

  @integration
  Scenario: The editor refuses a custom length longer than the plan allows
    Given an organization on a paid cloud plan that is not Enterprise
    When a manager enters a custom retention of 2 years
    Then the editor refuses to save it, naming the longest length the plan allows
    And a stored length longer than the plan allows reads as a read-only legacy entry

  @unit
  Scenario: A stored preset reads as the option that was picked
    Given an organization whose retention was set to the "1 year" option
    And the stored value carries the whole-week margin
    When the retention is shown in settings
    Then it reads "1 year", not the stored number of days

  @unit
  Scenario: A paid organization can save a retention as short as one week
    Given an organization on a paid, non-enterprise plan
    When a manager sets a retention of 7 days
    Then the change is accepted
    When the manager enters a custom retention shorter than one week
    Then the change is rejected as below the minimum

  @unit
  Scenario: A paid organization can save a custom retention
    Given an organization on a paid, non-enterprise plan
    When a manager enters a custom retention of 3 weeks
    Then the editor stores it as 21 days
    And the plan does not refuse the length

  @unit
  Scenario: A self-hosted deployment gets the full retention range on any paid plan
    Given a self-hosted deployment whose organization is on a paid, non-enterprise plan
    When a manager sets a custom retention of one year
    Then the plan does not cap the value to the fixed presets

  @unit
  Scenario: Keep-forever stays a platform-admin capability on every plan
    Given an organization on a paid plan
    And the acting user is not a platform administrator
    When the manager opens the retention policy editor
    Then keep-forever is not offered
    And attempting to set keep-forever is rejected

  @integration
  Scenario: A grandfathered value is shown but never silently changed
    Given a paid organization whose traces retention a platform administrator set to keep forever
    When a manager opens the retention policy editor for that scope
    Then the current value is shown as a read-only "legacy" entry
    And saving is disabled until the manager picks an available option
    And the stored retention is never shortened on its own

  @integration
  Scenario: Saving a policy from the editor never rewrites stored data by itself
    Given a manager is setting a new retention policy
    When they save it from the editor
    Then the editor saves only the scopes and the period
    And the page, not the editor, offers to apply it to stored data

  @unit
  # A checkout that carried a retention pick sets it instead: specs/billing/retention-at-upgrade.feature
  Scenario: A billing event never overwrites an existing retention policy
    Given an organization whose org-level traces retention is set to five years
    When a seat/subscription billing event without a retention pick is processed for that organization
    Then the five-year traces policy is left unchanged
    And only retention categories that had no policy are set to what the plan includes

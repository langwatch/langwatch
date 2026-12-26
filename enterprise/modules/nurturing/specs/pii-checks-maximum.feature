Feature: Nurturing tells an organization's admins about their PII checks maximum
  Data privacy records pii_checks_maximum_noticed once per organization, UTC month, alert and
  maximum: at 80 percent of the monthly maximum, and when PII checks pause at it (ADR-201).
  Product analytics and lifecycle messaging belong to nurturing, so nurturing subscribes to that
  fact and tells PostHog and Customer.io.

  @unit
  Scenario: Nurturing tells the organization's admins about their PII checks maximum
    Given data privacy recorded "pii_checks_maximum_noticed" for an organization with two admins and a member
    When nurturing receives it, once or redelivered
    Then each admin is tracked "pii_checks_maximum_noticed" once
    And the event carries the alert, the month, the use, the maximum, whether a guardrail ran and when checks resume
    And a member who is not an admin is told nothing

  @unit
  Scenario: An admin erased before the notice is delivered is not told
    Given a notice for an organization with two admins, one of them erased since
    When nurturing delivers it
    Then only the other admin is tracked, in PostHog and Customer.io

  @unit
  Scenario: The warning and the maximum are told apart
    Given data privacy recorded the warning at 80 percent and later the maximum in one month
    When nurturing receives both
    Then each admin is tracked once for each

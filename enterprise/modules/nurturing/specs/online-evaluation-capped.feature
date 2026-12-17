Feature: Nurturing hears when an online evaluation reaches its daily cap
  Evaluation records online_evaluation_capped once per monitor, UTC day, cap and monitor
  revision when an online evaluation refuses a run at its daily cap (ADR-241). Product analytics
  and lifecycle messaging belong to nurturing, so nurturing subscribes to that fact and tells
  PostHog and Customer.io, as it does for the scenario run cap.

  @unit
  Scenario: Nurturing tells Customer.io and PostHog when an online evaluation reaches its daily cap
    Given evaluation recorded "online_evaluation_capped" for an online evaluation of a project
    When nurturing receives it, once or redelivered
    Then every member of the project's organization is tracked "online_evaluation_capped" once
    And the event carries the project, the evaluation, the day and when it resumes
    And only PostHog also gets the cap and the spend, since every member is told
    And a project nurturing cannot place tells no one

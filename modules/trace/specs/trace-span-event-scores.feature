Feature: Scores on a step's events follow attribute rules

  The store holds an event's score under its full name, event.metrics.score. A step's details
  list it as score. A rule names the attribute as it is stored.

  @unit
  Scenario: A step's details apply an attribute rule to an event's score
    Given a rule restricts one score of an event to "Admins"
    When a viewer who is not an admin opens the details of the step that holds the event
    Then that score reads "[REDACTED] (visible to Admins)"
    And the event's other scores and details are shown as captured

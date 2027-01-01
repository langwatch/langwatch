Feature: A step's events follow the viewer's data-privacy rules

  The store holds an event's score under its full name, event.metrics.score. A step's details
  list it as score. A rule names the attribute as it is stored.

  @unit
  Scenario: A step's details apply an attribute rule to an event's score
    Given a rule restricts one score of an event to "Admins"
    When a viewer who is not an admin opens the details of the step that holds the event
    Then that score reads "[REDACTED] (visible to Admins)"
    And the event's other scores and details are shown as captured

  @unit
  Scenario: A step's details hide the text of its events with captured input
    Given captured input is restricted and tool calls are not
    When a viewer outside that audience opens the details of a step that holds a written comment
    Then the comment reads as redacted, as it does on the trace timeline
    And the event's scores are still shown
    And an evaluation event keeps the facts of its result, as the evaluation reads do

Feature: Create a scenario from the open trace
  A reader who finds a trace worth testing turns it into an agent test without
  leaving the drawer. The trace drawer's actions menu, next to "Add trace to
  dataset", opens Langy with the trace attached and asks it to write the scenario.

  @integration
  Scenario: The actions menu offers to create a scenario from the trace
    Given a member with Langy reads a trace in the drawer
    When they open the trace actions menu
    Then "Create scenario from trace" sits next to "Add trace to dataset"

  @integration
  Scenario: Creating a scenario opens Langy with the trace and the request
    Given a member with Langy reads a trace in the drawer
    When they choose "Create scenario from trace"
    Then Langy opens on a question asking it to turn the trace into an agent test
    And the trace is attached as context by its id

  @integration
  Scenario: A reader without Langy is not offered the action
    Given a member who cannot start a Langy conversation reads a trace
    When they open the trace actions menu
    Then "Create scenario from trace" is not offered

  @integration
  Scenario: A shared or sample trace is not offered the action
    Given a trace read on its public share page, or a sample preview trace
    When the reader opens the trace actions menu
    Then "Create scenario from trace" is not offered

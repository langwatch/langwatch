Feature: MCP online evaluation tools
  As a coding agent
  I want to set up online evaluations with the query and level the editor uses
  So that a team can run them without opening the screen

  @unit
  Scenario: Agent creates an online evaluation without a query
    Given the evaluator reads names the default query selects
    When the agent calls platform_create_monitor with a name and an evaluatorId
    Then the default query of that level is saved, application traffic only
    And the check type is read from the evaluator
    And the answer says what it judges and how to add an alert

  @unit
  Scenario: Agent creates one at conversation level with a query
    When the agent calls platform_create_monitor with level "conversation", a query and a daily cap
    Then those are saved with the default end rule
    And the answer names the level "conversation" and shows the query

  @unit
  Scenario: Agent creates one the default query does not fit
    Given the evaluator reads a name the default query does not select
    When the agent calls platform_create_monitor without a query
    Then at trace level it is created as before, and the answer says it judges every trace
    And at conversation level it is refused, naming the missing name

  @unit
  Scenario: Agent creates a batch without a schedule
    When the agent calls platform_create_monitor with level "batch" and no schedule
    Then it is refused with an example schedule
    And nothing is created

  @unit
  Scenario: The default query cannot be read
    Given the platform answers a server error for the defaults
    When the agent calls platform_create_monitor
    Then the error is returned
    And nothing is created

  @unit
  Scenario: Agent changes the query of an online evaluation
    When the agent calls platform_update_monitor with a query, or with a daily cap of null
    Then only what was sent changes

  @unit
  Scenario: Agent moves an online evaluation to another level
    When the agent calls platform_update_monitor with another level
    Then a queried conversation without a saved end rule gets the default one, and a saved one is kept
    And a saved end rule or schedule the new level does not take is cleared
    And an endRule or schedule of null clears the saved one

  @unit
  Scenario: Agent checks a query before saving it
    When the agent calls platform_check_monitor_query with a level, a query and an evaluatorId
    Then the answer has the variables, how much matched a day and the cost
    And a query that matches less than once a day is answered as a count over the window
    And a cost with no price is said to be unknown
    And nothing is saved

  @unit
  Scenario: Agent checks a query that cannot be saved
    When the agent calls platform_check_monitor_query with a query the platform refuses
    Then the answer is an error with each issue and where it is
    And nothing is counted

  @unit
  Scenario: Agent checks a query the evaluator cannot read
    Given the evaluator reads a name the query does not select
    When the agent calls platform_check_monitor_query
    Then the answer names it and says to select it

  @unit
  Scenario: Agent creates an evaluator with the answers that fail
    When the agent calls platform_create_evaluator with failOn
    Then the platform receives it

  @unit
  Scenario: The tools' examples name models that still answer
    When the agent lists the tools
    Then no description names a model its provider has shut down or is about to

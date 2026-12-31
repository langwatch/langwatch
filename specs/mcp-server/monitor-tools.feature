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
  Scenario: Agent changes the query of a conversation that never ends
    Given a conversation evaluation with no end rule and no idle timeout
    When the agent calls platform_update_monitor with only a query
    Then the default end rule is saved with it, so its conversations are judged
    And a saved end rule or idle timeout is left alone

  @unit
  Scenario: Agent sends a whole end rule with a query
    Given a conversation evaluation with no end rule
    When the agent calls platform_update_monitor with a query and an endRule
    Then that end rule is saved, and the defaults are not read

  @unit
  Scenario: Agent changes the query with a key that may not view evaluations
    Given an API key with evaluations:update and without evaluations:view
    When the agent calls platform_update_monitor with a query
    Then it is refused, nothing changes and the answer names evaluations:view

  @unit
  Scenario: Agent changes the query while the endpoint redirects to another origin
    Given LANGWATCH_ENDPOINT redirects to another origin, which answers 403 without the API key
    When the agent calls platform_update_monitor with a query
    Then it is refused, nothing changes and the answer says to set LANGWATCH_ENDPOINT to the final URL
    And it does not name evaluations:view

  @unit
  Scenario: Agent moves to an evaluator whose check type cannot be read
    Given the platform does not answer what an evaluator reads
    When the agent calls platform_update_monitor with an evaluatorId
    Then it is refused and nothing changes
    And with checkType that type is saved with the evaluator

  @unit
  Scenario: The tools say what an evaluator label takes
    When the agent lists the tools
    Then only the update tool says null runs the latest version, since create takes no null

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
    And a cost with no price is said to be unknown, with the reason only when the platform says it
    And a cost under a cent a day is said to be under 0.01 USD, never 0.00
    And the project's traces, counted over one day, are never said to be counted over seven
    And a batch over conversations is counted in conversations
    And no unit is given when the platform does not say what it counted
    And nothing is saved

  @unit
  Scenario: Agent sets the conditions a match must also meet
    When the agent calls platform_check_monitor_query, platform_create_monitor or platform_update_monitor with preconditions
    Then the check counts with them, and the create and the update save them
    And the answer and platform_get_monitor show them in words
    And at level batch the check, the create and the update are refused, and say to put the condition in the query
    And a saved condition that cannot be read does not stop platform_get_monitor

  @unit
  Scenario: Agent creates an online evaluation switched off
    When the agent calls platform_create_monitor with enabled false
    Then it is saved switched off, and the answer says how to start it
    And an older LangWatch that starts it anyway is asked to switch it off, and the answer says it ran
    And when that fails the error keeps the id, says it may be running and names the call to stop it

  @unit
  Scenario: Agent turns a template on
    When the agent calls platform_list_monitor_templates
    Then it reads each template's id, what it asks, whether it needs a span, and the project's tool spans
    And when the tool spans cannot be read the templates are still listed
    When the agent calls platform_apply_monitor_template with an id and a span
    Then the answer has the ids of the monitor and the evaluator, and how to switch it off
    And without a span a template that needs one is refused, and the answer says where the names are

  @unit
  Scenario: Agent works with the versions of an evaluator
    When the agent lists the versions, reads one, restores it and moves a label
    Then the platform brings the whole old version back as a new one
    And the answer names the new version and the labels that did not move

  @unit
  Scenario: Agent gives a decision model judge extra questions
    When the agent calls platform_create_evaluator or platform_update_evaluator with decisionAsks
    Then the platform receives them, and platform_get_evaluator shows them
    And the update sends its commitMessage

  @unit
  Scenario: Agent checks a query with an evaluator that calls no model
    When the agent calls platform_check_monitor_query with an evaluator that runs code or the query alone
    Then no model calls are named, and the cost still is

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
  Scenario: Agent reads what an online evaluation answered
    When the agent calls platform_get_monitor_results with an id
    Then the answer has its result, runs, cost, versions and most frequent errors over the last 7 days
    And it names the call that lists the failed results

  @unit
  Scenario: Agent lists the results that failed
    When the agent calls platform_get_monitor_results with view "latest" and failed
    Then only failed results are asked for, and each line names its trace

  @unit
  Scenario: Agent reads results with a key that hides content and cost
    Given an API key the project hides captured content and costs from
    When the agent calls platform_get_monitor_results
    Then the answer has the counts and says what is hidden and why

  @unit
  Scenario: Agent reads the batches and the topics
    When the agent calls platform_get_monitor_results with view "batches", then "topics"
    Then the answers list each period and each topic with its counts

  @unit
  Scenario: Agent reads topics by an outcome that judged none of the items
    When the agent calls platform_get_monitor_results with view "topics" and an outcomeMonitorId that judged none of them
    Then it is refused, naming the ids that can be sent

  @unit
  Scenario: Agent reads the batches with a key that hides content
    Given an API key the project hides captured content from
    When the agent calls platform_get_monitor_results with view "batches"
    Then each batch is listed without its error text, and the answer says the text is hidden

  @unit
  Scenario: Agent reads results with a parameter the view does not take
    When the agent calls platform_get_monitor_results with view "batches" and days
    Then it is refused, naming the parameter and the views that take it

  @unit
  Scenario: Agent lists the online evaluations with their results
    When the agent calls platform_list_monitors with results
    Then each line has the result, runs and cost of the last 7 days

  @unit
  Scenario: Agent previews the traces an online evaluation picks
    When the agent calls platform_preview_monitor with an id or a query
    Then the answer lists the newest traces with the variables the evaluator would read
    And it names the tool that tests them

  @unit
  Scenario: Agent previews with conditions no checked match meets
    Given conditions that none of the newest 200 matches meets, and older matches
    When the agent calls platform_preview_monitor
    Then the answer says how many matches were checked, and not that the query matched nothing

  @unit
  Scenario: Agent tests an online evaluation under a spending limit
    When the agent calls platform_test_monitor with a query, an evaluator and limitUsd
    Then the answer has each verdict and what the calls cost beside the limit

  @unit
  Scenario: Agent tests an online evaluation whose last call was still running
    When the agent calls platform_test_monitor and the request ends before one call answers
    Then the total is shown as "at least", because that call's cost is recorded later

  @unit
  Scenario: Agent tests traces the query no longer matches
    Given a topic evaluation that groups the window and answers no row for them
    When the agent calls platform_test_monitor
    Then the answer still has what the calls cost

  @unit
  Scenario: Agent tests with a key that hides content
    Given an API key that may not read captured content
    When the agent previews, tests or backtests an online evaluation
    Then the answer says the variables show no hidden text, and that the judge did not read it
    And a dataset backtest says neither

  @unit
  Scenario: Agent previews a query that matches nothing
    When the agent calls platform_preview_monitor or platform_test_monitor and no trace matches
    Then the answer says nothing was judged, and to raise days or check the query

  @unit
  Scenario: Agent tests with the conditions a match must also meet
    When the agent previews, tests or backtests with preconditions
    Then they are sent, so a match that does not meet them is not judged
    And at level batch the call is refused, and says to put the condition in the query

  @unit
  Scenario: Agent stops a paid run
    When the agent cancels platform_test_monitor, platform_backtest_monitor or platform_test_evaluator
    Then the request to the platform is closed, so no new judge call starts

  @unit
  Scenario: Agent tests an evaluator whose cost cannot be read
    Given a workflow evaluator that answers no cost
    When the agent calls platform_test_monitor
    Then the answer says the cost is unknown, not zero, and that the limit cannot stop such calls

  @unit
  Scenario: The paid tools tell the agent not to repeat a call that was lost
    When the agent lists the tools
    Then the test and the backtest say that a second call is a new paid run

  @unit
  Scenario: Agent backtests an online evaluation on past traces
    When the agent calls platform_backtest_monitor with an id
    Then each verdict is beside the stored one, and the answer counts the matches

  @unit
  Scenario: Agent backtests a judge on a dataset
    When the agent calls platform_backtest_monitor with a dataset and its columns
    Then each verdict is beside the expected answer, and the answer counts the matches

  @unit
  Scenario: Agent mixes trace and dataset fields in a backtest
    When the agent calls platform_backtest_monitor with a dataset and days
    Then it is refused, naming the field, before any judge call

  @unit
  Scenario: Agent creates an evaluator with the answers that fail
    When the agent calls platform_create_evaluator with failOn
    Then the platform receives it

  @unit
  Scenario: The tools' examples name models that still answer
    When the agent lists the tools
    Then no description names a model its provider has shut down or is about to

  @unit
  Scenario: Agent tests an evaluator on rows it sends
    When the agent calls platform_test_evaluator with an evaluator, rows and limitUsd
    Then the answer has each verdict beside its expected answer, how many match and the cost

  @unit
  Scenario: Agent checks a follow-up query before saving it
    When the agent calls platform_check_trigger_query with a query and the evaluation it follows
    Then the answer has the ids of the newest traces the query matched

  @unit
  Scenario: Agent checks a query its key may not read
    When the agent calls platform_check_trigger_query with a query over evaluations its key may not read
    Then the answer says the query can be saved and names the permissions that listing its matches needs

  @unit
  Scenario: Agent checks a follow-up query that cannot be saved
    When the agent calls platform_check_trigger_query with a query that does not parse
    Then the call is an error with each issue and its place

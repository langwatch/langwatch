Feature: Follow-up actions are saved from the online evaluation editor

  A follow-up action is a trigger whose monitorId names an online evaluation and whose query
  reads FROM evaluations with EvaluatorId = '<monitorId>'. The editor saves them over tRPC through
  the same query planner the public API uses: the flag, the description, the plan, the caps and
  the monitor match. It reads them back redacted, asks for a parse-only description while the
  author types, and saves the whole set in one call. Replicating an evaluation copies its
  follow-up actions. Design: the online evaluations makeover, deliveries 4.7 to 4.12.

  Rule: The drawer's save accepts a query

    @unit
    Scenario: Saving an automation with a rows query stores the plan and no filters
      Given release_online_evaluations_editor is on for the project
      When an email automation is saved with "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'mon-1' AND Passed = 0" and monitorId "mon-1"
      Then the row stores the query, the rows plan, monitorId "mon-1" and kind AUTOMATION
      And its filters are empty and its filterQuery is null

    @unit
    Scenario: Saving a value query stores the rule beside the delivery and pins the cadence
      Given release_online_evaluations_editor is on for the project
      When an email automation is saved with a value query on "mon-1" and a rule of value below 0.9 over 60 minutes
      Then the row is an ALERT with the value plan, sends immediately and its actionParams hold the members and the rule with its defaults

    @unit
    Scenario: A value query without a rule, or a rule beside a rows query, is refused
      Given release_online_evaluations_editor is on for the project
      When a value query is saved without a rule
      Then the save is refused with trigger_value_alert_rule_invalid and reason missing
      When a rows query is saved with a rule
      Then the save is refused with trigger_value_alert_rule_invalid and reason not_a_value_query
      And nothing is written

    @unit
    Scenario: A monitorId or a rule without a query is refused
      When an automation with filters is saved with monitorId "mon-1"
      Then the save is refused with trigger_monitor_mismatch
      When an automation with filters is saved with a value rule
      Then the save is refused with trigger_value_alert_rule_invalid
      And nothing is written

    @unit
    Scenario: A query that does not name the monitor is refused
      Given release_online_evaluations_editor is on for the project
      When a rows query naming "mon-2" is saved with monitorId "mon-1"
      Then the save is refused with trigger_monitor_mismatch and nothing is written

    @unit
    Scenario: A query saved while the flag is off is refused
      Given release_online_evaluations_editor is off for the project
      When an automation is saved with a query
      Then the save is refused with trigger_query_unavailable and nothing is written

    @unit
    Scenario: A query beside a filter or a graph is refused
      Given release_online_evaluations_editor is on for the project
      When an automation is saved with a query and a filterQuery
      Then the save is refused with trigger_query_conflict naming filterQuery

    @unit
    Scenario: Saving a query row with query null clears its query columns
      Given a trigger that stores a query, a plan and monitorId "mon-1"
      When it is saved with filters and query null
      Then its query, plan, monitorId and query migration are cleared

    @unit
    Scenario: The drawer refuses clearing the only query of a value alert
      Given a value alert with no graph
      When the drawer saves it with filters and query null
      Then the save is refused with trigger_filters_required and the query stays

    @unit
    Scenario: A save that omits the query of a value alert is refused like a clear
      Given a value alert with no graph, and a trace automation with a rows query
      When each is saved with filters and no query field
      Then the value alert is refused with trigger_filters_required and its query stays
      And the trace automation's query columns are cleared, as a save with query null clears them

    @unit
    Scenario: Saving a query automation without a query or a filter keeps its query
      Given a label automation and an annotation queue automation, each on a rows query and no filter
      When each is saved with a new name, no filter and no query field
      Then its name changes and its query, plan and monitorId stay

    @unit
    Scenario: Emptying the filter of an automation is refused, whatever query it derived
      Given an automation on a filter and the query derived from it
      When it is saved with no filter and no query field
      Then the save is refused with trigger_filters_required

    @unit
    Scenario: The drawer refuses a query whose shape would change the automation's kind
      Given a trace automation with a rows query and a value alert
      When the automation is saved with a value query, or the value alert with a rows query
      Then each save is refused with trigger_kind_immutable and both keep their query

    @unit
    Scenario: A save without a query writes the same row as before
      Given a trace automation saved with filters only
      Then the row carries no query columns, as the drawer's save always wrote it

  Rule: The editor describes a query while the author types

    @unit
    Scenario: A query the planner accepts is described with its plan and selections
      Given release_online_evaluations_editor is on for the project
      When "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'mon-1' AND Passed = 0" is described with monitorId "mon-1"
      Then the answer is valid with the rows plan and the selection "TraceId"

    @unit
    Scenario: A query the flag does not allow is described as unavailable
      Given release_online_evaluations_editor is off for the project
      When a query is described
      Then the answer is not valid with the issue code unavailable

    @unit
    Scenario: The statement's own issues pass through the description
      Given release_online_evaluations_editor is on for the project
      When a statement the analytics parser refuses is described
      Then the answer is not valid with the parser's issue code, message and position

    @unit
    Scenario: A statement no trigger can match by is described with the refusal reason
      Given release_online_evaluations_editor is on for the project
      When a statement with its own LIMIT is described
      Then the answer is not valid with the issue code unsupported_limit and a plain message

    @unit
    Scenario: A statement the save would refuse for its shape is described with that refusal
      Given release_online_evaluations_editor is on for the project
      When a traces statement with no condition is described
      Then the answer is not valid with the issue code filters_required

    @unit
    Scenario: A query that does not name the given monitor is described as a mismatch
      Given release_online_evaluations_editor is on for the project
      When a rows query naming "mon-2" is described with monitorId "mon-1"
      Then the answer is not valid with the issue code monitor_mismatch

  Rule: An evaluation's follow-up actions are read and counted

    @unit
    Scenario: The follow-up actions of a monitor are listed redacted and oldest first
      Given two live triggers with monitorId "mon-1", one deleted, and one with monitorId "mon-2"
      When the follow-up actions of "mon-1" are listed
      Then the two live "mon-1" triggers come back oldest first with their secrets redacted

    @unit
    Scenario: The follow-up actions of a monitor are counted
      Given two live triggers with monitorId "mon-1" and one deleted
      When the follow-up actions of "mon-1" are counted
      Then the count is 2

    @integration
    Scenario: The trigger repository finds a monitor's live follow-up actions
      Given triggers stored for "mon-1" in two projects, one of them deleted
      When the repository finds the live triggers of "mon-1" in the first project
      Then only that project's live triggers come back, oldest first

  Rule: The editor saves the whole set of follow-up actions at once

    @unit
    Scenario: Saving the set creates new actions, updates named ones and removes the rest
      Given monitor "mon-1" has follow-up actions A, B and C
      When the set is saved with A kept, B updated and one new action
      Then A is untouched, B is updated, the new one is created with monitorId "mon-1"
      And C is soft-deleted
      And the answer is the live set, redacted, oldest first

    @unit
    Scenario: A save from a tab that read the set earlier keeps an action saved since in another tab
      Given monitor "mon-1" has follow-up action A, read by two tabs
      And the first tab saves a new action B
      When the second tab saves the set with A kept, sending that it read only A
      Then B stays live, since the second tab never saw it to remove it
      And an action the second tab read and left out is still removed
      And a save that would replace an action the tab never read is refused before any write

    @unit
    Scenario: Saving the set asks delete beside update
      Given a member whose role grants triggers:update but not triggers:delete
      When the member saves the set of "mon-1"
      Then the save is refused with FORBIDDEN, since it removes the actions left out

    @unit
    Scenario: A removed Slack follow-up action releases its connection claim
      Given monitor "mon-1" has a Slack follow-up action holding its connection's claim
      When the set is saved without it
      Then it is soft-deleted through the trigger delete, which releases the claim

    @unit
    Scenario: One bad action in the set writes nothing
      Given monitor "mon-1" has follow-up action A
      When the set is saved with one valid new action and one whose query names another monitor
      Then the save is refused with trigger_monitor_mismatch
      And no trigger is created, updated or removed

    @unit
    Scenario: A replacement whose delete fails leaves the old alert alone, never both
      Given monitor "mon-1" has follow-up action A
      When the set is saved with a new action in place of A and the delete of A fails
      Then the save is refused and the new action is not created
      And A is still the one live action

    @unit
    Scenario: A set that would pass the value alert cap together is refused
      Given the project holds one value alert short of the cap
      When the set is saved with two new value alerts
      Then the save is refused with trigger_value_alert_limit and nothing is written

    @unit
    Scenario: Kept actions still count against the value alert cap
      Given monitor "mon-1" holds as many value alerts as the cap allows
      When the set is saved keeping all of them and adding one more value alert
      Then the save is refused with trigger_value_alert_limit and nothing is written

    @unit
    Scenario: A webhook that keeps its credentials on a new URL refuses the set before any write
      Given monitor "mon-1" has a webhook follow-up action
      When the set is saved with a new email action and the webhook moved to another URL
      And the webhook keeps its saved header value
      Then the save is refused with invalid_action_params and no action is created

    @unit
    Scenario: An action naming a trigger that is not this monitor's is refused
      Given a trigger of monitor "mon-2"
      When the set of "mon-1" is saved naming that trigger to keep or to update
      Then the save is refused with trigger_not_found and nothing is written

    @unit
    Scenario: A saved action marked inactive is paused through the toggle
      When the set is saved with a new action marked active false
      Then the action is created and then paused through the same path as the toggle

  Rule: Replicating an evaluation copies its follow-up actions

    @unit
    Scenario: A copy within the project keeps every action and points it at the new monitor
      Given monitor "mon-1" has an email, a Slack and a dataset follow-up action
      When they are copied to monitor "mon-2" in the same project
      Then three new triggers exist with monitorId "mon-2" and queries naming 'mon-2'
      And the answer is copied 3, skipped 0

    @unit
    Scenario: A copy to another project skips actions whose destination belongs to the project
      Given monitor "mon-1" has an email, a webhook, a Slack, a dataset and a label follow-up action
      When they are copied to monitor "mon-9" in another project
      Then the email, the webhook and the label are copied with queries naming 'mon-9'
      And the answer is copied 3, skipped 2

    @unit
    Scenario: An alert switched to the pass rate keeps its webhook's saved credentials
      Given monitor "mon-1" has a webhook alert on every fail with a saved Authorization header
      When the set saves a pass rate alert to the same URL that replaces it, with the header kept
      Then the new alert holds the saved header and the old one is removed
      And a save naming as replaced an action the set keeps, or one of another evaluation, is refused as trigger_not_found

    @unit
    Scenario: A paused action is copied paused, never active first
      Given monitor "mon-1" has a paused email follow-up action
      When the actions are copied to monitor "mon-2"
      Then the copy is written paused, with no separate pause after it

    @unit
    Scenario: A rerun of a copy pauses a copied action whose pause did not land
      Given monitor "mon-1" has a paused email follow-up action
      And monitor "mon-2" already holds an active copy of it with the same name and action
      When the actions are copied to monitor "mon-2" again
      Then the copy is paused and counted as copied

    @unit
    Scenario: A copied action the target project cannot plan is skipped
      Given monitor "mon-1" has an email follow-up action
      And release_online_evaluations_editor is off for the target project
      When it is copied to monitor "mon-9" in that project
      Then nothing is created and the answer is copied 0, skipped 1

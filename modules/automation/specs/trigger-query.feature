Feature: A trigger written as one LangWatchQL statement

  Behind release_online_evaluations_editor, a trigger can hold one LangWatchQL statement in
  `query` instead of `filterQuery` or `filters`. The statement says what the trigger is about
  and when it fires. On every write it is read through AnalyticsApi.describeLangWatchQLStatement
  and turned into a stored match plan: its subject (FROM traces or FROM evaluations), its shape
  (rows fire once per row, a value fires when it crosses a line) and where each condition is
  checked. The plan reuses the online evaluation's condition rules from the monitor contract.
  `triggerKind` is derived from the shape. `monitorId` links a follow-up action to the online
  evaluation whose results it reads. With the flag off, triggers behave exactly as before.
  Design: the online evaluations makeover, phase 4, deliveries 4.2 and 4.3.

  Rule: The plan is derived from the described statement

    @unit
    Scenario: A statement over traces selecting TraceId fires once per row on the settled trace
      Given the statement "SELECT TraceId FROM traces WHERE TotalCost > 0.5 AND has(Models, 'gpt-5')"
      When its plan is derived
      Then the subject is traces and the shape is rows
      And both conditions are checked on the settled trace as one trace filter
      And the plan needs no ClickHouse

    @unit
    Scenario: A statement over evaluations checks result columns on the evaluation event
      Given the statement "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0"
      When its plan is derived
      Then the subject is evaluations and the shape is rows
      And both conditions are checked on the evaluation event
      And the compiler adds the condition "(Origin = 'online' OR IsGuardrail = 1)", marked as added

    @unit
    Scenario: A trace condition on an evaluations statement is checked on the settled trace
      Given the statement "SELECT TraceId FROM evaluations WHERE Passed = 0 AND TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 1)"
      When its plan is derived
      Then the trace condition becomes the plan's trace filter

    @unit
    Scenario: A condition the trace filter language cannot say needs ClickHouse
      Given a statement over traces with a text search on the captured output
      When its plan is derived
      Then that condition runs on the micro-batch and the plan needs ClickHouse

    @unit
    Scenario: A statement selecting a value aliased value is a value statement and derives the ALERT kind
      Given the statement "SELECT countIf(Passed = 0) / count() AS value FROM evaluations WHERE EvaluatorId = 'monitor_1'"
      When its plan is derived
      Then the shape is value and the trigger kind is ALERT

    @unit
    Scenario: A statement on another view, with no id or value, or with its own LIMIT is refused
      Given a statement that reads spans, selects neither an id nor a value, or names a LIMIT
      When its plan is derived
      Then it is refused with the matching reason

    @unit
    Scenario: A trace subquery with its own LIMIT or HAVING is checked in ClickHouse
      Given the statement "SELECT TraceId FROM evaluations WHERE Passed = 0 AND TraceId IN (SELECT TraceId FROM traces WHERE TotalCost > 0.5 LIMIT 1)"
      When its plan is derived
      Then the subquery is not read as a trace filter, since the filter would drop its LIMIT
      And that condition runs on the micro-batch and the plan needs ClickHouse

    @unit
    Scenario: A rows statement that filters after the WHERE is refused
      Given the statement "SELECT TraceId FROM traces WHERE TotalCost > 0.5 GROUP BY TraceId HAVING count() > 5"
      When its plan is derived
      Then it is refused with the reason "having", since the micro-batch reads a short window and its groups would not be whole

    @unit
    Scenario: A rows statement bound by the dashboard period is refused
      Given the statement "SELECT TraceId FROM evaluations WHERE Passed = 0 AND ScheduledAt >= {dashboard_context_period_start:DateTime64(3)}"
      When its plan is derived
      Then it is refused with the reason "period", since a rows trigger has no window to bind
      And a period parameter inside a trace subquery is refused the same way

  Rule: The query flag is cheap on the hot path

    @unit
    Scenario: The query flag is read once per project for a short while
      Given a project whose triggers hold queries
      When many traces and evaluation results of it land within thirty seconds
      Then the flag and the project's organization are read once for all of them
      And a read that fails answers off and is read again on the next event

  Rule: A write with a query is validated and stored with its plan

    @integration
    Scenario: Creating an automation over the API with a query stores the query and its plan
      Given release_online_evaluations_editor is on for the project
      When an automation is created over the API with a query over traces
      Then it is stored with the query, its plan and the AUTOMATION kind, and no filterQuery

    @integration
    Scenario: A follow-up action names its online evaluation in monitorId
      Given release_online_evaluations_editor is on and the project has the online evaluation "monitor_1"
      When an automation is created with monitorId "monitor_1" and a query reading that evaluation's results
      Then it is stored with monitorId "monitor_1"

    @integration
    Scenario: A follow-up action is unlinked from its online evaluation with monitorId null
      Given an automation created with monitorId "monitor_1" and a query reading that evaluation's results
      When it is updated with monitorId null and no query
      Then monitorId is cleared and its query and plan stay

    @integration
    Scenario: A query is refused while the flag is off
      Given release_online_evaluations_editor is off for the project
      When an automation is created over the API with a query
      Then it is refused with "trigger_query_unavailable" and nothing is stored

    @integration
    Scenario: An unreadable query is refused with the parser's code
      Given release_online_evaluations_editor is on for the project
      When an automation is created with a query the parser refuses
      Then it is refused with "trigger_query_invalid"

    # The project's own runs read cost, so without this check a member could learn costs from an alert.
    @unit
    Scenario: A query that reads cost is refused to a member who may not see cost
      Given a member who may not see cost
      When they save an automation whose query reads trace cost, type that query in the editor, or
        switch on an automation that holds it
      Then it is refused with "trigger_query_invalid" and the issue names the cost column
      And a member who may see cost saves the same query

    @unit
    Scenario: A query that reads cost is refused to an API key that may not see cost
      Given an API key without the permission to see cost
      When it creates or updates an automation whose query reads trace cost
      Then the query is refused with "trigger_query_invalid"

    # The jobs run as the project, so cost is all a save takes away from the project's own views.
    @unit
    Scenario: A key with no other permission saves a query that reads no cost
      Given an API key that holds the triggers permissions and no other
      When it saves an automation whose query reads traces and annotations
      Then the query is judged by what the project may read, less its cost

    @integration
    Scenario: Switching on a query that reads cost is refused to whoever may not see cost
      Given an automation that is off and whose stored query reads trace cost
      When an API key without the permission to see cost switches it on, by an update or the enable route
      Then it is refused with "trigger_query_invalid" and stays off
      But the key may still edit an automation that is already on
      And switch on one whose query the platform wrote for its filter

    @unit
    Scenario: A member who may not see cost does not switch on a query that reads it
      Given an automation that is off and whose stored query reads trace cost
      When a member who may not see cost switches it on in the app
      Then it is refused with "trigger_query_invalid" and stays off

    # Its runs read tool calls whatever the project's rule says, so a switch asks no more of it.
    @unit
    Scenario: A stored query that reads tool calls is switched on again in a project that restricts them
      Given a project that restricts tool calls, and an automation there that is off and reads them
      When a member switches it on again
      Then it is switched on, though a save of the same query is refused

    @unit @integration
    Scenario: A query that changes while its automation is switched on is not switched on unchecked
      Given an automation that is off and whose stored query was checked for whoever switches it on
      When another query is saved before the switch is written
      Then the switch is refused with "trigger_query_changed" and the automation stays off

    @integration
    Scenario: A query with a condition only ClickHouse can check is saved to run on the micro-batch
      Given release_online_evaluations_editor is on for the project
      When an automation is created with a condition only ClickHouse can check
      Then it is saved with a rows plan that needs ClickHouse (trigger-query-microbatch.feature)

    @integration
    Scenario: A query sent with filterQuery is refused
      Given release_online_evaluations_editor is on for the project
      When an automation is created with both query and filterQuery
      Then it is refused with "trigger_query_conflict"

    @integration
    Scenario: A query over traces with no condition is refused as matching every trace
      Given release_online_evaluations_editor is on for the project
      When an automation is created with "SELECT TraceId FROM traces"
      Then it is refused with "trigger_filters_required"

    @integration
    Scenario: A monitorId that names no evaluation, or a query that does not read it, is refused
      Given release_online_evaluations_editor is on for the project
      When an automation is created with a monitorId the project does not have, or whose query reads another evaluation
      Then it is refused with "trigger_monitor_not_found" or "trigger_monitor_mismatch"

    @integration
    Scenario: An update replaces the query and its plan, and filterQuery is still accepted
      Given an automation created with a query
      When it is updated with a new query, and another automation is updated with filterQuery only
      Then the first stores the new query and plan, and the second keeps working on filterQuery

    @integration
    Scenario: The query, monitor and plan columns round-trip through Postgres
      Given a trigger written with a query, a monitorId and a plan
      When it is read back and listed among the project's active trace triggers
      Then the query, monitorId and plan come back as written

  Rule: Rows are matched in memory on the settled trace or on the evaluation event

    @unit
    Scenario: A trace statement's plan filter is confirmed at settlement
      Given release_online_evaluations_editor is on and a trigger whose plan is over traces
      When a match of it settles
      Then the plan's trace filter is checked against the settled trace
      And the trace's spans are read only when the filter names span fields

    @unit
    Scenario: An evaluations trigger fires only from the evaluation event, never from the trace event
      Given release_online_evaluations_editor is on and a trigger whose plan is over evaluations
      When a trace settles with no evaluation result
      Then no match is recorded for it

    @unit
    Scenario: An evaluation result that passes the evaluation-event conditions records a match
      Given release_online_evaluations_editor is on and a trigger on failing results of "monitor_1"
      When an online result of "monitor_1" fails
      Then one match is recorded for its trace

    @unit
    Scenario: A result that does not pass the evaluation-event conditions records nothing
      Given release_online_evaluations_editor is on and a trigger on failing results of "monitor_1"
      When a result of "monitor_1" passes, or a result of another evaluation fails
      Then no match is recorded

    @unit
    Scenario: Backfill and audit results never fire and guardrail results do
      Given release_online_evaluations_editor is on and a trigger on failing results of "monitor_1"
      When a failing result of "monitor_1" arrives from a backfill, an audit, or a guardrail
      Then only the guardrail result records a match

    @unit
    Scenario: A failing result fires its trigger whatever else lands on the trace
      Given release_online_evaluations_editor is on and a trigger on failing results of "monitor_1"
      And a failing result of "monitor_1" and passing results of other evaluations arrive on one trace inside one settle window
      When the passing results arrive last and no result can be read back from storage yet
      Then one match is recorded for the trace

    @unit
    Scenario: With the flag off a trigger that has only a query matches nothing
      Given release_online_evaluations_editor is off and a trigger with a query and no filterQuery or filters
      When a trace settles and an evaluation result arrives
      Then no match is recorded and a recorded match is not confirmed

    @unit
    Scenario: With the flag off a trigger that also has filterQuery keeps matching by it
      Given release_online_evaluations_editor is off and a trigger with both a query and a filterQuery
      When a match of it settles
      Then the filterQuery is checked, as before

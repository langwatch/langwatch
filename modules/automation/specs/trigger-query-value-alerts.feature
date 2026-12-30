Feature: A trigger whose query selects a value alerts when the value crosses a line

  Behind release_online_evaluations_editor, a trigger whose query selects one number AS value
  (and optionally a count AS n, grouped by up to 50 groups) is an ALERT. Its rule lives in the
  trigger's actionParams beside the delivery: operator, threshold, timePeriod in minutes,
  minResults (default 20) and cooldownMinutes (default 60). The graph alert sweep checks it every
  twelfth of its window and at most once a minute, runs the statement as the project over that
  window (held back a minute for ingestion), and keeps one incident per group on the fire
  ledger. A value alert only notifies. Design: the online evaluations makeover, delivery 4.5.

  Rule: A value statement is saved with its alert rule

    @integration
    Scenario: A graph alert's condition can be set to a value query but not to a rows query
      Given a graph alert on a custom graph with its threshold, operator and window
      When its query is updated to a value statement over the API
      Then the update succeeds, keeps the graph and reads the stored threshold as the value rule
      When its query is updated to a rows statement
      Then the update is refused with trigger_query_conflict naming customGraphId
      And a new delivery on that graph alert keeps the graph's rule, its series included

    @integration
    Scenario: Creating a value alert over the API stores the query, its value plan and the rule
      Given release_online_evaluations_editor is on for the project
      When an email automation is created with "SELECT countIf(Passed = 0) / count() AS value, count() AS n FROM evaluations WHERE ScheduledAt >= {dashboard_context_period_start:DateTime64}" and a rule of value above 0.2 over 60 minutes
      Then the trigger kind is ALERT, the plan has the value shape and the stored rule has minResults 20 and cooldownMinutes 60
      And the response states the rule in valueAlert

    @integration
    Scenario: A value statement sent without a rule, or a rule sent with a rows statement, is refused
      Given release_online_evaluations_editor is on for the project
      When a value statement is saved with no valueAlert
      Then the save is refused with trigger_value_alert_rule_invalid and reason missing
      And a rows statement saved with a valueAlert is refused with reason not_a_value_query

    @integration
    Scenario: A value alert that would act on traces instead of notifying is refused
      Given release_online_evaluations_editor is on for the project
      When a value statement is saved with the ADD_TO_DATASET action
      Then the save is refused with trigger_value_alert_action_unsupported

    @integration
    Scenario: A project holding 25 value alerts cannot save a 26th
      Given the project already has 25 value alerts
      When another value alert is created
      Then the save is refused with trigger_value_alert_limit
      And updating one of the 25 is still accepted

    @unit
    Scenario: The value alert limit's message names the limit and where to make room
      When a save is refused with trigger_value_alert_limit and limit 25
      Then the message says a project can run up to 25 alerts on a value and this save would go over
      And it says to delete one on the Automations page or save fewer

    @integration
    Scenario: An unrelated update of a value alert leaves its delivery and rule as stored
      Given a value alert read by one update while another update saves a new recipient
      When the first update changes only the name
      Then it writes no delivery or rule, so the new recipient stays

    @integration
    Scenario: Clearing the only query of a value alert is refused
      Given a value alert with no graph
      When it is updated with an empty or null query, or with a trace filter in place of the query
      Then the update is refused with trigger_filters_required and the query stays
      And a graph alert holding a value query can still clear it and keeps its graph

    @integration
    Scenario: A query whose shape would change the automation's kind is refused
      Given a value alert and a trace automation with a rows query
      When the value alert is updated with a rows query, or the automation with a value query
      Then each update is refused with trigger_kind_immutable and both keep their kind and query

    @integration
    Scenario: A graph rule sent to a graph alert holding a value query is refused
      Given a graph alert whose condition is a value query
      When it is updated with a graphAlert rule
      Then the update is refused with trigger_query_conflict naming graphAlert
      And the stored rule stays, since the value rule shares its operator and threshold

    @unit
    Scenario: A value statement that ignores the period, or groups by an expression it does not select, is refused
      Given a statement selecting AS value with no dashboard period parameter
      Then its plan is refused with reason window
      And a statement grouping by a column it does not select is refused with reason group

    @unit
    Scenario: A GROUP BY ALL value statement selecting another aggregate is refused
      Given a statement with GROUP BY ALL that selects "sum(CostUsd) AS total" besides its value
      Then its plan is refused with reason group, since that aggregate would change the group's key
      And a GROUP BY ALL statement selecting only columns besides value and n groups by those columns

  Rule: The sweep checks each due value alert on its cadence

    @unit
    Scenario: A value sweep that fails leaves the graph alerts of its tick checked
      Given the value sweep cannot list the projects holding a value alert
      When the shared schedule ticks
      Then the graph-alert candidates of that tick are still answered and the failure is logged

    @unit
    Scenario: With the flag on the graph path leaves a graph alert holding a value query to the sweep
      Given a graph alert whose condition was set to a value query
      And the online evaluations editor flag is on for its project
      When trace activity or the heartbeat asks the graph path to check it
      Then the graph path skips it without reading the graph series
      And records no check, so the sweep's own check stays the latest

    @unit
    Scenario: With the flag off a graph alert holding a value query still runs on its graph
      Given a graph alert whose condition was set to a value query
      And the online evaluations editor flag is off for its project
      When trace activity asks the graph path to check it
      Then its graph series is evaluated as before

    @unit
    Scenario: A value alert is checked every twelfth of its window and at most once a minute
      Given a value alert over 60 minutes checked 4 minutes ago
      Then it is not due, and it is due once 5 minutes have passed
      And an alert over 6 minutes is due again only after a minute
      And an alert never checked is due at once

    @unit
    Scenario: With the flag off a value alert is not checked
      Given release_online_evaluations_editor is off for the project
      And the project has a due value alert
      When the sweep runs
      Then no candidate is returned and no statement runs

    @unit
    Scenario: The statement runs over the window, held back for ingestion
      Given a value alert over 60 minutes
      When it is checked at 12:00
      Then the statement runs as the project from 10:59 to 11:59 with LIMIT 51 appended
      And a statement bounded only by the period start is bounded by the period end too, so no row after 11:59 counts

    @unit
    Scenario: A saved value alert keeps running in a project that restricts tool calls
      Given a value alert whose query reads tool calls, in a project that restricts them
      When it is checked and its value breaches
      Then it fires, as it does without the restriction

    @unit
    Scenario: The origin guard lands on the statement's own WHERE, not in a comment
      Given an evaluations value statement whose leading comment and a subquery also say WHERE
      When the check builds the statement it runs
      Then the origin guard is ANDed onto the first condition after the top-level WHERE only
      And a WHERE whose conditions sit inside parentheses is guarded inside them

  Rule: One incident per group fires once and resolves

    @unit
    Scenario: A value past the threshold made of at least minResults results fires an incident
      Given a value alert of value above 0.2 with minResults 20
      When the statement returns value 0.5 and n 20
      Then one incident opens and one notification is sent with reason scheduled-check

    @unit
    Scenario: A value made of fewer than minResults results is recorded as not enough results and keeps the open incident
      Given a value alert with an open incident and minResults 20
      When the statement returns value 0 and n 19
      Then nothing is sent, the incident stays open and the check is skipped as not_enough_results

    @unit
    Scenario: An open incident resolves when the value recovers
      Given a value alert with an open incident
      When the statement returns a value inside the threshold made of enough results
      Then the incident is resolved and nothing is sent

    @unit
    Scenario: A resolved group waits out the cooldown before it fires again
      Given a value alert with cooldownMinutes 60 whose incident resolved 30 minutes ago
      When the value crosses the threshold again
      Then nothing is sent and the check is skipped as cooling_down
      And once 60 minutes have passed since it resolved a new incident opens

    @unit
    Scenario: A retried fire keeps its delivery digest until the incident resolves
      Given a breaching group whose notification fails for one recipient after another got it
      When the next check fires the group again
      Then it sends with the same digest, so the recipient who got it is not sent it twice
      And a fire after the incident resolved sends with a new digest

    @unit
    Scenario: A notification that fails is recorded and tried again at the next due check, not on every sweep
      Given a breaching value alert whose webhook answers HTTP 500
      When the sweep checks it
      Then the check is recorded as not delivered, with the value it observed, and the sweep does not fail
      And no incident stays open, so the next due check, a twelfth of the window later, sends it again
      And the automation shows that it could not reach its destination

    @unit
    Scenario: A notification whose incident cannot be freed is sent again once its send lease ends
      Given a breaching value alert whose notification fails
      And freeing its incident fails too, so the incident stays open with its send pending
      When the next due check runs inside the two minute send lease
      Then nothing is sent and the check is recorded as not delivered
      When a due check runs after the lease
      Then the notification is sent once, and a later check sends nothing more

    @integration
    Scenario: A check whose claim was taken over never frees or marks its successor's claim
      Given a claim whose send stayed pending past its lease, taken over by a later check
      When the first check's late release or mark arrives
      Then it changes nothing, and the claim stays pending for the check that took it over

    @unit
    Scenario: A sent notification whose incident cannot be marked sent keeps its incident open
      Given a breaching value alert whose notification is sent
      And marking its incident sent fails
      Then the check is recorded as fired and the incident stays open

    @unit
    Scenario: A check that sends nothing and cannot free its claim is recorded as not delivered
      Given a breaching value alert whose notification has no one left to send to
      And freeing its claim fails
      Then the check is recorded as not delivered, and the claim is taken over after its lease

    @unit
    Scenario: A grouped statement keeps one incident per group
      Given a value alert grouped by Model
      When two groups cross the threshold and one does not
      Then two incidents open, one per group, each notified with its group label
      And a group already firing is not notified again

    @unit
    Scenario: A notification names the value for what it measures
      Given a value alert whose statement selects countIf(Passed = 1) / count() AS value
      When it fires
      Then the notification's metric label reads "pass rate", and its seriesName stays "value"
      And countIf(Passed = 0) / count() reads "fail rate", avg(Score) "average score" and count() "count"
      And any other expression reads as written, such as "quantile(0.95)(DurationMs)" or "ifNull(avg(Score), 0)" with its commas, a quoted escape or a GROUP BY after it
      And a grouped value adds its group, such as "fail rate (Model=gpt-5)"

    @unit
    Scenario: More than 50 groups are skipped as too large
      Given a value alert grouped by a column with 51 values
      When the statement returns 51 rows
      Then nothing is sent and the check is skipped as result_too_large

  Rule: The view of a value alert says what it watches and how its last check went

    @integration
    Scenario: Viewing a value alert shows its condition, its query and its last check
      Given a value alert on "value under 0.9 over 1 hour" whose last notification could not be delivered
      When the member opens it from the Automations list
      Then the badge reads "Watches a query", not "Watches a trace filter"
      And the conditions read "value under 0.9 over 1 hour" above its query, never "Matches every trace"
      And the history says "The automation could not reach its destination"
      And a graph alert moved onto a value query shows that query, not "Watches a graph"

    @integration
    Scenario: Viewing a grouped or never checked value alert still says what it watches
      Given a value alert grouped by model on "value under 0.9 over 1 hour" that has not been checked yet
      When the member opens it from the Automations list
      Then the conditions read "any group's value under 0.9 over 1 hour", never only "custom query"
      And the history says the alert has not been checked yet and its query is checked a few times per window

    @unit
    Scenario: The view of a value alert says how often its query is checked
      Given a value alert over a 1 hour window
      When the member opens it from the Automations list
      Then "What happens next" says its query is checked every 5 minutes
      And it never says it acts as soon as a matching trace arrives
      And a paused value alert reads as a paused alert

  Rule: The incidents live on the fire ledger

    @integration
    Scenario: A group's incident is claimed once, read back open and resolved in Postgres
      Given a value alert of the project
      When an incident is claimed for a group, then claimed again for the same group
      Then the second claim is refused as already claimed, the open incident is read back with its group key
      And after it resolves a new claim for that group succeeds and the resolved incident is listed since its time

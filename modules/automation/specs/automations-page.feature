Feature: The Automations page lists every trigger as one statement
  Behind release_online_evaluations_editor, the Automations tab (/:project/automations/automations)
  shows one list of every trigger that watches something: a statement over traces, a follow-up
  action of an online evaluation, or a custom statement. Each row says its name, what it is about
  (a subject chip), when it fires in plain words, what it does, its status and when it last fired.
  The list filters by subject and by action. One editor writes a trigger: Plain words and Query
  tabs over one LangWatchQL statement, the same component the online evaluation editor's What to
  evaluate renders, a When row for a statement that returns a value, an estimate of matches a
  day and Send a test. With the flag off, the page is the one it was before.
  Design: the online evaluations makeover, phase 4, delivery 4.8 (actions.md 6.8).

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages automations opens the Automations tab

  Rule: One list says what each trigger is about and when it fires

    @unit
    Scenario: A follow-up action on every fail reads as every fail, grouped by its cadence
      Given a trigger with the statement "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0" and a 15 minute digest
      When its condition is put in plain words
      Then it reads "every fail, grouped every 15 min"

    @unit
    Scenario: A pass rate alert reads as the rate under its line over its window
      Given a value trigger whose statement is the pass rate of "monitor_1" with a rule of value under 0.9 over 60 minutes
      When its condition is put in plain words
      Then it reads "pass rate under 90% over 1 hour"

    @unit
    Scenario: A rows statement names the conditions its author wrote
      Given a trigger with the statement "SELECT TraceId FROM traces WHERE TotalCost > 0.5 AND has(Models, 'gpt-5')" and a 15 minute digest
      When its condition is put in plain words
      Then it reads "every matching trace where TotalCost > 0.5 and has(Models, 'gpt-5'), grouped every 15 min"

    @unit
    Scenario: A statement the words cannot say reads as a custom condition
      Given a trigger whose statement groups by model
      When its condition is put in plain words
      Then it reads "custom query"

    @unit
    Scenario: The subject chip names traces, the evaluation or custom
      Given a trigger over traces, a trigger following up "Refund check" and a trigger over every evaluation
      When their subjects are named
      Then the chips read "Traces", "Refund check" and "Custom"

    @integration
    Scenario: The list shows name, subject, condition, action, status and last fired
      Given the project has a follow-up action of "Refund check" that sends a Slack message
      When the Automations tab renders
      Then its row shows the subject "Refund check", the condition in plain words, "Slack", "Active" and when it last fired

    @integration
    Scenario: A trigger of a paused evaluation reads as paused with it
      Given the online evaluation "Refund check" is paused
      And it has an active follow-up action
      When the Automations tab renders
      Then that row's status reads "Paused with the evaluation"

    @integration
    Scenario: The list filters by subject and by action
      Given the project has a trigger over traces that emails and a follow-up action that sends to Slack
      When the member filters the subject to "Refund check"
      Then only the follow-up action is listed
      When the member clears the subject and filters the action to "Email"
      Then only the trace trigger is listed

    @integration
    Scenario: With the flag off the Automations tab is the list it was
      Given release_online_evaluations_editor is off
      When the Automations tab renders
      Then it shows the Watches column and no subject chips

  Rule: One editor writes one statement

    @integration
    Scenario: The editor shows Plain words and Query over one statement
      When the member creates a trigger from the Automations tab
      Then the editor shows the tabs Plain words and Query
      And editing the Query tab changes what Plain words draws after the parse

    @integration
    Scenario: A value statement adds a When row
      Given the statement returns a value
      When Plain words renders
      Then a When row offers the threshold, the window, the minimum results and the cooldown

    @integration
    Scenario: A statement the parse refuses shows the issue and cannot be saved
      Given the member writes a statement over spans
      When the parse answers
      Then the Query tab shows the issue
      And Save is refused with the issue named

    @integration
    Scenario: The estimate says about how many traces match a day
      Given the statement is over traces and parses
      When the estimate answers 40 matches a day
      Then the editor shows "Matches about 40 a day"

    @integration
    Scenario: Above about 100 matches a day the editor proposes a value alert
      Given a statement over traces that matches about 3,000 a day and sends Slack messages
      When the estimate answers
      Then the editor suggests alerting on a rate instead of every match

    @integration
    Scenario: Saving writes the statement and the value rule
      Given a value statement with a rule of value above 0.2 over 60 minutes
      When the member saves
      Then the upsert carries the query and the value rule

    @integration
    Scenario: A refused save keeps the editor open with the server's reason
      Given the server refuses the save because the project holds 25 value alerts
      When the member saves
      Then the editor stays open and names the limit

    @integration
    Scenario: Send a test sends the trigger's message to its destination
      Given a saved trigger that sends email
      When the member clicks Send a test
      Then the test fire is sent for that trigger

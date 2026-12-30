Feature: The Automations page lists every trigger as one statement
  Behind release_online_evaluations_editor, the Automations tab (/:project/automations/automations)
  shows one list of every trigger that watches something: a statement over traces, a follow-up
  action of an online evaluation, or a custom statement. Each row says its name, what it is about
  (a subject chip), when it fires in plain words, what it does, its status and when it last fired.
  The list filters by subject and by action. One editor writes a trigger: Simple and Query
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
    Scenario: A dataset follow-up action reads as every fail
      Given an Add to dataset trigger of "monitor_1" with the statement the follow-up actions row writes
      When its condition is put in plain words
      Then it reads "every fail", not the statement's conditions with the evaluation's id
      And with a grouped cadence it reads "every fail, grouped every hour"

    @unit
    Scenario: A rows statement names the conditions its author wrote
      Given a trigger with the statement "SELECT TraceId FROM traces WHERE TotalCost > 0.5 AND has(Models, 'gpt-5')" and a 15 minute digest
      When its condition is put in plain words
      Then it reads "every matching trace where TotalCost > 0.5 and has(Models, 'gpt-5'), grouped every 15 min"

    @unit
    Scenario: The live application condition reads in the evaluation editor's words
      Given a trigger whose statement keeps the origins '' and 'application' and one more condition
      When its condition is put in plain words
      Then it reads "every matching trace from your live application, not tests or simulations, where TotalCost > 0.5"
      And with no other condition it ends after "simulations"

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

    @unit
    Scenario: A batch alert reads as its batch condition under the evaluation's batches
      Given a batch alert of "Refund check" on a batch's pass rate under 90%
      When its condition is put in plain words and its subject named
      Then it reads "a batch's pass rate under 90%" and the chip reads "Refund check batches"
      And an average score alert reads "a batch's average score under 0.5"
      And a judged count alert reads "a batch judges fewer than 100"
      And an early stop alert reads "a batch stops early (capped, limited or failed)"
      And the subject filter keeps "Refund check batches" apart from "Refund check"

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
    Scenario: The list says why the privacy settings paused an automation
      Given an automation paused because its query reads trace output the privacy settings hide
      When the member points at its "Paused" badge
      Then it reads "Paused: this query reads trace output, which your privacy settings hide from automations. Change the query or the privacy rule, then switch it back on."

    @integration
    Scenario: The drawer says from when a paused automation stopped
      Given an automation paused because its query reads trace output the privacy settings hide
      When the member opens it
      Then it says when it stopped, that traces from then on were not acted on, and how to switch it back on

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
    Scenario: The editor shows Simple and Query over one statement
      When the member creates a trigger from the Automations tab
      Then the editor shows the tabs Simple and Query, open on Query
      And editing the Query tab changes what Simple draws after the parse

    @integration
    Scenario: A follow-up action opened in the editor names its evaluation in Simple
      Given a webhook follow-up action of the evaluation "Bad output check" on every fail
      When the member opens it in the editor
      Then Simple reads "Watches the results of Bad output check, and fires on every fail."

    @integration
    Scenario: A value statement adds a When row
      Given the statement returns a value
      When Simple renders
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
      And it shows a query that returns one number over the alert's window

    # A saved automation keeps its kind: a save that turns matches into a value is refused.
    @integration
    Scenario: A saved automation with many matches is told to alert from a separate one
      Given a saved automation over traces that matches about 3,000 a day
      When the estimate answers
      Then the editor suggests a separate alert, with the same query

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

  Rule: The editor opens only what it can save back as it was

    @integration
    Scenario: With the flag off a link to the statement editor opens the old editor
      Given the online evaluations editor flag is off
      When a link opens the statement editor
      Then the old automation editor opens instead

    # Emails and the REST API's platformUrl link every automation to the editor by one address.
    @integration
    Scenario: A link to an automation written as a query opens its query
      Given an automation written as a query
      When a link opens its editor
      Then the statement editor opens with its query
      And with the flag off, or for an automation on filters, the old editor opens

    @integration
    Scenario: A link waits to know which editor it opens
      Given a link to an automation's editor
      When the flag or the automation is still being read
      Then a loading drawer shows, with nothing to type into

    @integration
    Scenario: A link to a deleted automation says it is gone
      Given an automation written as a query that was deleted since its link was sent
      When the link opens its editor
      Then the drawer says the automation no longer exists, and does not load on

    @integration
    Scenario: The statement editor says from when a paused automation stopped
      Given an automation paused because its query reads trace output the privacy settings hide
      When it opens in the statement editor
      Then it says when it stopped, why, and how to switch it back on

    @integration
    Scenario: A label automation opens read-only, not as an email
      Given an automation that adds a label
      When it is opened from the list or a link
      Then it opens read-only instead of in the statement editor

    @integration
    Scenario: Turning the statement into a value statement drops a picked dataset
      Given the member picked Add to dataset on a rows statement
      When the statement becomes a value statement
      Then the action reads Send a message and Save does not send a dataset

    @unit
    Scenario: Editing an automation keeps the settings its controls do not draw
      Given a webhook automation that sends PUT with headers and a body
      When the member saves after changing only its name
      Then the method, headers and body are saved as they were

    @unit
    Scenario: A test fire repeats the webhook's stored method, headers and body
      Given a webhook automation that sends PUT with a kept header and a body
      When the member sends a test
      Then the test sends PUT with the kept header and the body

    @unit
    Scenario: Picking another dataset keeps its sample rate and drops the old mapping
      Given a dataset automation that keeps one in ten matches
      When the member picks another dataset
      Then the sample rate stays and the old dataset's column mapping goes

    @integration
    Scenario: Editing an automation keeps its severity
      Given an automation with severity critical
      When the member saves after changing only its name
      Then the upsert carries the stored severity

    @integration
    Scenario: The old editor saves a query automation without touching its query
      Given a label or annotation queue automation on a query and no filter
      When the member saves after changing only its name
      Then the save goes through, with no filter and no query field

    @integration
    Scenario: The old editor says that conditions replace a query
      Given a label or annotation queue automation on a query and no filter
      When the member opens what it watches in the old editor
      Then it shows the query and says that adding conditions replaces it
      And for a label it says to leave the conditions empty, as a label needs a query

    @integration
    Scenario: Editing an automation keeps its message templates
      Given an automation with a custom email subject
      When the member saves after changing only its name
      Then the upsert carries the stored templates

    @unit
    Scenario: Email cannot be picked when the installation cannot send email
      Given the installation has no mail provider
      Then Email is shown disabled and a new automation starts on a webhook

    @integration
    Scenario: The value rule fields show what will be saved
      Given a value statement with its When row
      When the member types -5 into Minimum results and leaves the field
      Then the field shows 0, the value the rule saves


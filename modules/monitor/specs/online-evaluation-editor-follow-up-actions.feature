Feature: Follow-up actions in the online evaluation editor
  Behind release_online_evaluations_editor, the "Follow-up actions" row of the editor's "When it
  runs and what happens" section is a view over the automation triggers whose monitorId is this
  evaluation. Automation lends the block to monitor's editor through monitor's extension token.
  Ticking an action opens one or two lines of settings with defaults; folded, a grey summary
  says what it does. The controls write the trigger's statement: "on fail" writes `Passed = 0`,
  the rate control writes a value statement with its rule. A trigger edited on the Automations
  page into something the block cannot draw shows its summary and "Edit in Automations". Saving
  the evaluation saves the block after it, through saveFollowUpActions. Deleting the evaluation
  says how many follow-up actions go with it; replicating it copies them.
  Design: the online evaluations makeover, phase 4, delivery 4.9 (actions.md 2.1, 3, 6.8).

  Background:
    Given a project with release_online_evaluations_editor on
    And a member who manages evaluations opens the editor

  Rule: The controls write the statement

    @unit
    Scenario: On fail writes a rows statement over the evaluation's results
      Given the evaluation "monitor_1"
      When the alert is set to every fail
      Then its statement is "SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0"

    @unit
    Scenario: On fail reads the score of an evaluation that answers with one
      Given the evaluation "monitor_1" answers with a score, which holds no pass or fail
      When a score under 3 counts as a fail
      Then every action on a fail writes "Score < 3" in place of "Passed = 0"
      And the block reads each one back with its line, and the Automations page says "every score under 3"
      And an action under another line stays undrawn, so it is never rewritten

    @integration
    Scenario: A score judge says below which score a result counts as a fail
      Given a judge scoring from 1 to 5
      When the member ticks "Add a label"
      Then the row shows "Counts as a fail below" at 3, once for every ticked action on a fail
      And the line follows the judge's range until it is typed
      And a judge answering with pass or fail shows no line
      And a saved action on Passed = 0 is rewritten to the score line on the next save

    @integration
    Scenario: A score line goes with the score judge it was set for
      Given an action on a score under 3
      When the member switches from the score judge to PII detection or code
      Then the line goes and the action writes "Passed = 0", since a clean trace can score 0 there
      But a line that was saved with a code judge stays with it

    @integration
    Scenario: The follow-up actions follow what the judge answers with
      Given a peer lends the follow-up actions row
      When the member picks a score judge
      Then the row is told that results carry a score
      And a pass or fail judge and a query judge tell it they carry a pass or fail
      And PII detection and code tell it neither

    @unit
    Scenario: The rate control writes a value statement and its rule
      Given the evaluation "monitor_1"
      When the alert is set to pass rate under 90% over 1 hour
      Then its statement selects the pass rate AS value and the count AS n over the dashboard period
      And it counts only results with a pass or fail, over the evaluations view's ScheduledAt
      And its rule is value under 0.9 over 60 minutes

    @unit
    Scenario: The average score control writes a value statement and its rule
      Given the evaluation "monitor_1"
      When the alert is set to average score under 0.7 over 24 hours
      Then its statement selects the average score AS value and the count AS n over the dashboard period
      And its rule is value under 0.7 over 1440 minutes, with the default minimum results and cooldown

    @unit
    Scenario: A saved average score alert reads back into its controls
      Given a trigger whose average score statement and rule the block wrote
      When the block reads it back
      Then it is drawn as average score under its line over its window

    @integration
    Scenario: The alert offers the average score beside the pass rate
      Given a trace-level evaluation with follow-up actions open
      When the alert's When picker is opened
      Then it offers every fail, the pass rate and the average score
      And picking the average score shows its line and window

    @integration
    Scenario: A windowed alert offers 7 days and says how many results it needs
      Given a trace-level evaluation with follow-up actions open
      When the alert is set to the pass rate or the average score
      Then the window picker goes up to 7 days
      And the line reads "with at least 20 results"
      And an alert saved over 7 days reads back into its controls
      And the message it sends says "last 7 days"

    @unit
    Scenario: The average score line starts inside the judge's range
      Given a judge scoring from 1 to 5
      When the alert is set to the average score, or a batch's average score
      Then its line starts at 3
      And with no known range it starts at 0.5

    @integration
    Scenario: The average score line follows the judge's range until it is typed
      Given an alert on the average score whose line was not typed
      When the judge's range changes from 1 to 5 into 0 to 10
      Then the line moves from 3 to 5
      And a line the member typed, or a saved one, stays

    @unit
    Scenario: A saved trigger the block printed reads back into its controls
      Given a trigger whose statement and rule the block wrote
      When the block reads it back
      Then it is drawn with the same controls

    @unit
    Scenario: A trigger edited into something else cannot be drawn
      Given a trigger of this evaluation whose statement also checks the trace cost
      When the block reads it back
      Then it is not drawable

  Rule: Ticking an action opens its settings, folding shows a summary

    @integration
    Scenario: Ticking Send alert opens its settings with defaults
      When the member ticks "Send alert"
      Then a line offers Send to, When "every fail" and Grouped "every 15 min", and Send a test

    @integration
    Scenario: A saved action shows a grey summary until opened
      Given the evaluation has a follow-up action that sends to Slack on every fail, grouped every 15 minutes
      When the editor opens
      Then "Send alert" is ticked and its summary reads the destination and "every fail, grouped every 15 min"

    @integration
    Scenario: An action edited on the Automations page links there
      Given the evaluation has a follow-up action whose statement the block cannot draw
      When the editor opens
      Then the action shows its name and an "Edit in Automations" link

    @integration
    Scenario: Add to dataset picks a dataset
      When the member ticks "Add to dataset"
      Then a line offers the datasets of the project

    @integration
    Scenario: A picked dataset shows what fills each of its columns
      Given a dataset with the columns trace_id, input, reason and notes
      And the evaluation is given the variables input and output
      When the member picks it under "Add to dataset"
      Then trace_id starts on the trace id, input on the evaluation's input and reason on its reason
      And notes starts empty
      And the save writes that mapping

    @integration
    Scenario: A column takes another value of the evaluation or a field of the trace
      Given a saved "Add to dataset" action whose dataset has the columns input and notes
      When the member fills notes from the evaluation's reason
      Then each column offers the evaluation's result and variables above the trace's fields
      And the save keeps the other columns as they were

    @integration
    Scenario: A column says why it stays empty in a project with restricted data
      Given the project hides trace output
      And columns are filled from a variable, the result's reason, the trace's output and its spans
      When the member opens the action
      Then "Some data is restricted in this project. These columns stay empty: input, reason, answer." shows
      And "These can miss a part: steps." follows for the column filled from the spans
      And the trace id's column is not named
      And nothing shows once no column takes restricted data, or in a project with no privacy rule

    @integration
    Scenario: A saved dataset action with no mapping names its empty columns too
      Given an "Add to dataset" action saved before columns could be mapped
      And the project hides trace output
      When the member opens the action
      Then the columns filled from the evaluation's variables are named as empty

    @integration
    Scenario: A saved dataset action with no mapping shows what it fills today
      Given an "Add to dataset" action saved before columns could be mapped
      When the member opens it
      Then trace_id, passed, score, label, reason and each variable's column show their value
      And the other columns are empty, and nothing counts as changed

    @integration
    Scenario: A dataset whose columns are all empty asks for a value
      Given none of the picked dataset's columns matches a value by name
      When the member saves
      Then "Pick a value for at least one column." shows next to "Add to dataset"

    @integration
    Scenario: Add a label names the label and saves it over the failing results
      When the member ticks "Add a label" and names it "needs-review"
      And the evaluation saves as "monitor_1"
      Then saveFollowUpActions is called with an ADD_LABEL action on every fail of "monitor_1"
      And the label comes off when a later result passes, unless the member unticks that

    @integration
    Scenario: Add to annotation queue sends every failing result to a person or a queue
      Given the project has an annotation queue and the organisation has members
      When the member ticks "Add to annotation queue" and picks the queue
      And the evaluation saves as "monitor_1"
      Then saveFollowUpActions is called with an ADD_TO_ANNOTATION_QUEUE action on every fail of "monitor_1"
      And with nobody picked, "Pick a person or a queue." blocks the save

    @unit
    Scenario: A saved annotation queue action reads back into its controls
      Given the evaluation has a saved "Add to annotation queue" action on every fail
      When the block reads it back
      Then it is drawn with the people and queues it sends to, and saved back under the same trigger

  Rule: A ticked action without a destination blocks the save

    @integration
    Scenario: A ticked action without a destination is marked next to it on Save
      Given the member ticked "Add to dataset" and picked no dataset
      When the member presses Save
      Then the row tells the editor it is blocked
      And "Pick a dataset." shows next to "Add to dataset" as an alert the tick points to

    @integration
    Scenario: A just ticked action shows no issue before Save
      Given the member has no email address to default to
      When the member ticks "Send alert" and its settings open with no address yet
      Then nothing turns red, and "Add an email address." shows only as why Send a test is off
      But the row still tells the editor it is blocked
      And once the member presses Save the issue shows next to "Send alert"

    @unit
    Scenario: A webhook URL the save would refuse is caught by the editor
      Given the member ticked "Send alert" to a webhook on "https://hooks.example.com:8443/in"
      Then the editor holds the save back, and once Save is pressed "Only the default https port (443) is allowed." shows next to "Send alert"
      And a plain http URL shows "The webhook URL must use https."

    @unit
    Scenario: The webhook URL check follows the server's local URL switch
      Given the deployment runs with WEBHOOKS_UNSAFE_ALLOW_LOCAL_URLS on
      When the page's config carries it in the automation slice
      Then "http://localhost:9557/hook" shows no issue next to "Send alert", as the server would save it
      And with the switch off, or a page config without the slice, the same URL shows "The webhook URL must use https."

    @unit
    Scenario: An action adding to a deleted dataset says so and asks for another
      Given a saved "Add to dataset" action whose dataset was deleted
      When the project's datasets have loaded
      Then its summary reads "a deleted dataset" instead of a dataset name
      And "The dataset this action added to was deleted. Pick another dataset." shows next to it
      And while the datasets are still loading the summary reads "a dataset" and no issue shows

    @unit @integration
    Scenario: A review action naming someone who left asks for another
      Given a saved "Add to annotation queue" action to "Refund review" and Sam, who left the organisation
      When the project's queues and the organisation's members have loaded
      Then "No longer here: Sam. Pick another person or queue." shows next to it and blocks the save
      And while either is still loading no issue shows

    @unit
    Scenario: A project at the dataset list limit never reads an older dataset as deleted
      Given the project's dataset list returns its limit of 200 datasets
      And an action adds to an older dataset that is not in that list
      When the editor and the Automations list show the action
      Then neither says the dataset was deleted, and the save is not blocked
      And a cached list, or one whose refresh failed, never reads a dataset as deleted

    @integration
    Scenario: The evaluation does not save while a follow-up action is blocked
      Given the lent row says a ticked action misses its destination
      When the member presses Save
      Then nothing is saved and the editor asks to fix the marked fields

    @integration
    Scenario: A lent row replaces the disabled follow-up actions
      Given automation lends the follow-up actions row
      When the editor opens
      Then the row is the lent one, not the disabled actions

  Rule: Saving the evaluation saves its follow-up actions

    @integration
    Scenario: Saving the evaluation saves the block after it
      Given the member ticked "Send alert" on every fail to an email address
      When the evaluation saves as "monitor_1"
      Then saveFollowUpActions is called for "monitor_1" with one action on every fail

    @integration
    Scenario: A failed follow-up save keeps the evaluation saved and says so
      Given the evaluation saves
      And saveFollowUpActions is refused
      When the save finishes
      Then the member is told the follow-up actions were not saved, in the title, whatever the refusal

    @integration
    Scenario: Saving follow-up actions refreshes each automation's own read
      Given the evaluation has two follow-up actions
      When the block saves one and removes the other
      Then the saved one's read holds what the save returned and the removed one's is read again

    @integration
    Scenario: Save stays busy while the follow-up actions save
      Given a new evaluation saves and its follow-up actions are still saving
      When the member presses Save again
      Then no second evaluation is created

    @integration
    Scenario: A new evaluation whose follow-up save failed keeps the ticked actions
      Given a new evaluation saved and saveFollowUpActions was refused
      When the saved evaluation opens for Save again
      Then the follow-up actions block still shows the actions the member ticked

    @integration
    Scenario: A switch that failed after removing the old alert saves the alert again
      Given a saved every-fail alert switched to the pass rate, and the save failed after removing the old alert
      When the member switches it back to every fail and saves again
      Then the alert is written as a new one, not skipped as unchanged nor sent under the removed id
      And an alert the failed save already wrote is saved over, not written twice
      And an action kept undrawn is never taken into a drawn slot, so it is never dropped
      And when the live actions cannot be read again, the next save reads them first and saves nothing while that read fails
      And edits made while that read waits stay in the form

    @integration
    Scenario: Clearing every tick of a held draft saves nothing and forgets the draft
      Given a new evaluation saved and saveFollowUpActions was refused
      When the member clears every tick and saves again
      Then nothing is saved and the evaluation opens later with nothing ticked

    @integration
    Scenario: Saving the evaluation with the follow-up actions unchanged sends nothing
      Given the evaluation has follow-up actions
      When the evaluation saves with nothing in the row changed
      Then saveFollowUpActions is not called

    @integration
    Scenario: A member who cannot edit automations sees the follow-up actions read-only
      Given the member can edit the evaluation but not update or delete automations
      When the editor opens
      Then the ticks are disabled, no settings open and the evaluation save writes no actions
      And each saved action still shows its summary as plain text
      And a stored score line reads "Counts as a fail below 2" as text

    @integration
    Scenario: Saving the evaluation keeps an action's stored name
      Given an alert renamed on the Automations page
      When the member changes its grouping and saves the evaluation
      Then the alert is saved under the name it was given

    @integration
    Scenario: Send a test says why it is off
      Given an alert to an email address that is not filled in yet
      Then Send a test is off and the reason reads "Add an email address."

    @integration
    Scenario: Send a test from a saved alert repeats its stored webhook settings
      Given a saved webhook alert that sends PUT with a kept header and a body
      When the member sends a test
      Then the test carries the alert's id, its method, header and body

    @integration
    Scenario: Picking another dataset keeps the sample rate
      Given a dataset action that keeps one in ten failures
      When the member picks another dataset
      Then the save keeps the sample rate and drops the old dataset's mapping

    @integration
    Scenario: The delete confirmation counts the follow-up actions that go with it
      Given the evaluation has 2 follow-up actions
      When the member asks to delete it
      Then the confirmation says 2 follow-up actions are deleted with it

    @integration
    Scenario: The replicate prompt shows the follow-up note once another project is picked
      Given a peer lends the replicate prompt a note
      When the member opens the replicate prompt
      Then no note shows until a project is picked
      And none shows when the member picks this same project, since that copy keeps every action
      When the member picks another project to replicate it into
      Then the lent note shows

    @integration
    Scenario: The replicate prompt says which follow-up actions stay in this project
      Given the evaluation has a webhook, a label and a dataset follow-up action
      When the replicate note is drawn for another project
      Then it says 1 follow-up action uses this project's Slack, dataset or queue, so it stays here
      And it does not claim a total of actions left out, since the target decides the rest

    @unit
    Scenario: Replicating an evaluation copies its follow-up actions
      Given an evaluation with an email and a Slack follow-up action
      When it is replicated into another project
      Then the email action is copied with the new evaluation's id and the Slack action is skipped

  Rule: The block never rewrites a stored action it cannot draw exactly

    @unit
    Scenario: Switching a saved alert between every fail and the pass rate saves a new one
      Given the evaluation has a saved alert on every fail
      When the member switches it to the pass rate and saves
      Then the alert is saved as a new action named for the pass rate
      And the alert on every fail is deleted with the rest of the set it is not named in
      And the new alert names the old one as replaced, so a webhook's saved header or signing secret carries over to the same URL

    @unit
    Scenario: A paused follow-up action is kept as it is
      Given the evaluation has a follow-up action that is paused
      When the evaluation saves
      Then the action is kept, not deleted or woken

    @unit
    Scenario: An alert with custom message templates is kept as it is
      Given an alert on every fail whose email subject was written on the Automations page
      When the block reads it
      Then it is shown undrawn with a link, and a save keeps it

    @unit
    Scenario: A rate finer than the control stays undrawn
      Given a pass rate alert stored under 90.004%
      When the block reads it
      Then it is shown undrawn, so a save does not round it to 90%

  Rule: At batch level only an alert on the batch results can be set up (ADR-263)

    @unit
    Scenario: A batch alert writes its statement and a rule that fires once per window
      Given a batch-level evaluation "monitor_1"
      When the alert is set to a batch's pass rate under 90%
      Then its statement is the evaluation's pass rate, and its rule is value under 0.9 with batch metric pass_rate
      And it keeps no window, minimum or cooldown, since each settled window is checked once
      And an average score alert reads avg(Score), a judged count or early stop alert reads count()
      And the block reads each one back into the same controls

    @integration
    Scenario: At batch level the alert offers the batch conditions and saves a batch alert
      Given a batch-level evaluation with no follow-up actions
      When the member ticks Send alert
      Then Send alert opens with When set to the pass rate under 90%
      And each action on one result is off, saying why on hover with a button that leaves batches
      And the conditions are the pass rate, the average score, fewer judged than a line, and an early stop
      And saving the evaluation saves one alert named "<evaluation>: batch alert" with its batch rule

    @integration
    Scenario: An alert saved at another level becomes a batch alert when the evaluation moves to batch level
      Given a trace-level evaluation with an alert on every fail
      When the evaluation is moved to batch level and saved
      Then the alert is saved as a new batch alert that replaces the stored one

    @integration
    Scenario: The pass rate line takes a fractional value typed one key at a time
      Given the alert fires when the pass rate drops
      When the member types 99.5 into the line
      Then the field shows 99.5 and the saved rule is under 99.5%


Feature: Batch level in the online evaluation editor
  Behind release_online_evaluations_editor the editor's level settings offer Batch next to Trace
  and Conversation. A batch-level evaluation runs every hour, day or week in the member's time
  zone, judges each trace or each conversation its statement matches in the window that just
  closed, and its statement reads both period parameters so every pass stays inside that window.
  The evaluation's Results tab lists its batches, newest first. ADR-261.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: A batch statement reads the period of its window
    When the parts are printed at batch level over traces
    Then the WHERE bounds OccurredAt by the period start and end parameters before the conditions
    And over conversations it bounds LastTraceAt the same way
    And reading the parts back leaves the period out of the conditions

  @unit
  Scenario: The period hint reads the schedule in plain words
    When the hint is written for every hour, every day and every week
    Then it reads "Every hour, over the hour before.", "Every day at 00:00, over the day before." and "Every Monday at 00:00, over the week before."
    And a schedule the editor does not offer reads its cron

  @unit
  Scenario: A batch reads its status as N of M judged
    When a batch is judged, capped, limited, failed or still judging
    Then it reads "120 of 312 judged", "Capped, 120 of 312 judged", "Limited, 9,800 of 12,000 judged" and "Judging, 40 of 312 so far"
    And a failed one reads the reason it stopped, such as "Took longer than an hour"

  @unit
  Scenario: The editor says the batch limit when a window matches more than a batch judges
    Given a daily batch whose estimate matches about 14,300 traces a day
    When the limit note is written
    Then it reads "About 14,300 traces match each day. Each batch judges the first 10,000 and leaves the rest."
    And an hourly batch at the same rate says nothing, since about 596 match each hour

  @integration
  Scenario: The editor shows the batch limit before saving
    Given a batch-level draft whose estimate matches more items a window than one batch judges
    When the estimate comes back
    Then the Runs on row says how many match each window and that each batch judges the first 10,000

  @unit
  Scenario: A batch-level evaluation with a query is edited in the editor
    When a member edits a batch-level evaluation with a query
    Then the editor accepts it

  @integration
  Scenario: The level settings offer Batch
    When the member opens the level token in Plain words
    Then Trace, Conversation and Batch can be picked, with no "Soon" label

  @integration
  Scenario: Picking Batch shows the period and the item settings
    When the member picks Batch
    Then the period offers Hourly, Daily and Weekly, with Daily picked
    And the item offers Trace and Conversation
    And the hint reads "Every day at 00:00, over the day before."

  @integration
  Scenario: Picking Batch over traces bounds the statement by the window
    When the member picks Batch
    Then the Query tab reads FROM traces and bounds OccurredAt by the period start and end
    And Plain words reads "Every day's traces, the judge reads the input and the output."

  @integration
  Scenario: Picking Conversation as the batch item reads the conversations view
    Given the member picked Batch
    When the member picks Conversation as the item
    Then the Query tab reads FROM conversations, selects TraceId and ConversationId and bounds LastTraceAt by the period
    And picking Trace again brings back the statement it had

  @integration
  Scenario: Saving a batch-level evaluation sends the level, the statement and the schedule
    Given the member picked Batch and Weekly
    When the member saves it
    Then the online evaluation is written with level batch, the bounded statement and the weekly cron in the member's time zone
    And no end rule is sent

  @integration
  Scenario: At batch level the sample control and per-trace follow-up actions are hidden
    When the member picks Batch
    Then the sample control is not shown and every match in the batch is judged
    And only Send alert is offered among the follow-up actions

  @integration
  Scenario: Test it at batch level sends the schedule
    When the member picks Batch and Hourly
    Then Test it previews the bounded statement at batch level with the hourly schedule
    And a test run sends the hourly schedule on the draft

  @integration
  Scenario: A saved batch-level evaluation opens with its period and item
    Given a saved batch-level evaluation over conversations every week
    When the member opens its edit address
    Then the level settings show Batch, Weekly and Conversation
    And saving it again sends the same schedule

  @integration
  Scenario: The Batches section lists windows newest first
    Given a batch-level evaluation with a judged, a capped and a limited window
    When the member opens its Results tab
    Then the Batches section lists the windows newest first, each from its start to its end
    And the capped one reads "Capped, 120 of 312 judged"

  @integration
  Scenario: The Batches section says when the first batch runs before there is one
    Given a batch-level evaluation with no window yet
    When the member opens its Results tab
    Then the Batches section says the first batch runs within a minute, over the last full day

  @integration
  Scenario: A failed window shows its error
    Given a batch-level evaluation whose latest window failed
    When the member opens its Results tab
    Then that window has a Failed badge and its line is the reason it stopped, not the word Failed again

  @integration
  Scenario: The Batches section shows a failure to load with a retry
    Given the batches cannot be read
    When the member opens the Results tab of a batch-level evaluation
    Then the Batches section shows the error with a way to try again

  @integration
  Scenario: A trace-level evaluation has no Batches section
    When the member opens the Results tab of a trace-level evaluation
    Then no Batches section is shown

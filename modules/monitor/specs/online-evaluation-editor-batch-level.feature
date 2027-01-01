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
  Scenario: Picking Batch keeps every condition when the item stays the same
    Given a trace-level statement with a condition the words cannot say, such as SpanCount * 2 > 9
    When the member picks Batch over traces
    Then the batch statement keeps that condition after the window bounds
    And only moving between traces and conversations leaves out the conditions the other item cannot read

  @unit
  Scenario: A saved batch statement opens at the item its own FROM reads
    When a saved batch statement is read for the item it judges
    Then one whose FROM reads conversations opens at Conversation, the view named bare, in backticks or in double quotes
    And a bracket inside a quoted alias does not hide that FROM
    And one over traces that names conversations only in a literal, a comment or a nested query opens at Trace

  @unit
  Scenario: The period hint reads the schedule in plain words
    When the hint is written for every hour, every day at 16:00 and every Tuesday at 09:00
    Then it reads "Every hour, over the hour before.", "Every day at 16:00, over the day before." and "Every Tuesday at 09:00, over the week before."
    And a window of 14 days reads "over the 14 days before"
    And a schedule the editor does not offer reads its cron

  @unit
  Scenario: A new batch runs at the hour it was set up, never all at midnight
    Given it is Wednesday 16:20 for the member, in a project whose minute is 0
    When the member picks a daily batch
    Then it runs every day at 16:00
    And a weekly batch runs every Wednesday at 16:00

  @unit
  Scenario: New batches of different projects start at different minutes
    Given each project has a stable minute, the one the topic clustering move gives it
    When members of many projects set up a new batch in the same hour
    Then each batch starts at its own project's minute of that hour, so they do not start together
    And a custom schedule moved to an offered period takes the project's minute too

  @unit
  Scenario: A schedule off the hour keeps its minute
    Given a batch stored as 37 14 * * *
    Then its hint reads "Every day at 14:37, over the day before."
    And picking another hour, weekday, window or period keeps the minute 37
    And an hourly batch at that minute reads "Every hour at 37 minutes past, over the hour before."

  @unit
  Scenario: The day, the hour and the window of a batch can be changed
    Given a weekly batch every Wednesday at 16:00
    When the member picks Friday, 08:00 and a window of 14 days
    Then the schedule runs every Friday at 08:00 over the 14 days before, so windows may overlap
    And a stored cron the editor cannot show, such as 0 9 * * 1-5, stays a custom schedule

  @integration
  Scenario: The batch settings offer the day, the hour and the window
    Given the member picked Batch and Weekly
    Then the settings offer a weekday, an hour and a window, starting on today and this hour
    And picking another hour changes the hint and the schedule a save sends

  @integration
  Scenario: Overlapping windows say an item can be judged more than once
    Given the member picked a daily batch
    When the member picks a window of 7 days
    Then the editor says a trace can be judged up to 7 times and cost up to 7 times the estimate
    And a window no longer than the time between batches says nothing

  @unit
  Scenario: A batch statement without its window bound is bounded for the member
    Given a batch statement with no WHERE, with only the start bound, or with its own WHERE holding an OR
    When it is sent to be checked, tested or saved
    Then the window's start and end bounds are ANDed in before the member's conditions, which stay wrapped
    And GROUP BY, ORDER BY and LIMIT stay after the WHERE
    And a WHERE inside a subquery, a literal or a comment is not read as the statement's own
    And a selected column named like a clause is not read as that clause
    And a statement that already reads both bounds is sent as written

  @unit
  Scenario: A condition on a column named like a clause stays whole in a batch
    Given a batch statement whose WHERE compares a column named format, limit or settings
    When it is sent to be checked, tested or saved
    Then the whole condition stays inside the wrapped WHERE
    And a real LIMIT, FORMAT or SETTINGS after it stays after the WHERE

  @unit
  Scenario: A comment in a batch statement never swallows its closing parenthesis
    Given a batch statement with a quote inside a comment, or a comment after its closing ;
    When it is sent to be checked, tested or saved
    Then the closing parenthesis sits on its own line after the comment
    And the closing ; is left out

  # A batch accepts a query over either view, so the item picked does not say what it reads.
  @integration
  Scenario: The batch's question follows the view its query reads
    Given a batch-level evaluation over traces whose query Simple cannot show in full and whose question reads {{output}}
    When the member leaves Trace as the batch item and writes a query over conversations
    Then the question reads {{conversation}}
    And picking Conversation as the item leaves it reading {{conversation}}
    When they write a query over traces that selects only output
    Then the question reads {{output}}

  @integration
  Scenario: A query the words cannot show in full stays as written when its level changes
    Given a saved evaluation whose query holds an ORDER BY and a comment
    When the member picks Conversation, then Batch
    Then the Query tab still shows the query as it was written, and it is checked at the level picked
    When they save
    Then the query is saved as written, with only the bounds of the batch's window added
    And the judge still reads the variables the query selects

  @integration
  Scenario: Simple opens once the batch item is the one the typed query reads
    Given the member picked Batch over traces and typed a query over conversations that Simple can show in full
    Then Simple is closed, since the item is a trace
    When the member picks Conversation as the item
    Then Simple opens and the query stays as typed

  @unit
  Scenario: A saved evaluation left without a query gains no condition when its level changes
    Given a saved evaluation whose query was emptied
    When the member picks Batch or Conversation
    Then the new statement reads the level's default variables with no application condition
    And a new evaluation still starts from its live application

  @integration
  Scenario: A batch query typed without its window is never refused for it
    Given the member picked Batch and typed a query over conversations with no WHERE
    Then no "Bound the batch by its window" refusal shows
    And Save sends the statement bounded by LastTraceAt

  @unit
  Scenario: A batch reads its status as N of M judged
    When a batch is judged, capped, limited, failed or still judging
    Then it reads "120 of 312 judged", "Capped, 120 of 312 judged", "Limited, 9,800 of 12,000 judged" and "Judging, 40 of 312 so far"
    And a failed one reads the reason it stopped, such as "Took longer than an hour"
    And items skipped and items that failed with an error are named apart, as in "318 of 346 judged, 28 skipped, 2 failed with an error"

  @unit
  Scenario: A batch still judging without a known total reads how many it judged so far
    Given a batch still judging whose matched total is not known yet
    Then it reads "Judging, 317 so far", never "317 of 0"
    And once the total is known it reads "Judging, 317 of 1,200 so far"

  @unit
  Scenario: A batch whose results are no longer kept never reads as 0 judged
    Given a judged and a capped batch whose results are no longer kept
    Then they read "312 of 312 sent, results no longer kept" and "Capped, 120 of 312 sent, results no longer kept"

  @unit
  Scenario: Test it at batch level names the window it reads
    Given a batch-level draft whose preview read 17 Dec, 00:00 to 18 Dec, 00:00 UTC
    When Test it says what it reads
    Then the range menu reads "Latest batch" and the line under it "17 Dec, 00:00 to 18 Dec, 00:00"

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
    When the member opens the level token in Simple
    Then Trace, Conversation and Batch can be picked, with no "Soon" label

  @integration
  Scenario: Picking Batch shows the period and the item settings
    When the member picks Batch
    Then the period offers Hourly, Daily and Weekly, with Daily picked
    And the item offers Trace and Conversation
    And the hour picked is this hour at the project's minute
    And picking Hourly, which has no hour to pick, says when it runs

  @integration
  Scenario: Picking Batch over traces bounds the statement by the window
    When the member picks Batch
    Then the Query tab reads FROM traces and bounds OccurredAt by the period start and end
    And Simple reads "Every day's traces from your live application, not tests or simulations, the judge reads the input and the output."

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
  Scenario: A weekly batch of conversations saves from plain words alone
    Given a new evaluation on Simple
    When the member opens the level, picks Batch, Weekly and Conversation, then closes it and saves
    Then no refusal about the batch's window is shown at any step
    And the online evaluation is written over conversations bounded by the week, with the weekly schedule

  @integration
  Scenario: At batch level the sample control is hidden
    When the member picks Batch
    Then the sample control is not shown and every match in the batch is judged

  @integration
  Scenario: Test it at batch level sends the schedule
    When the member picks Batch and Hourly
    Then Test it previews the bounded statement at batch level with the hourly schedule
    And a test run sends the hourly schedule on the draft
    And once the run answers, the window line reads the window the run read, not the preview's
    And a run with no match says no trace in this window matches the query

  @integration
  Scenario: A batch-level draft can be tested on a picked range instead of its latest batch
    Given Test it reads the latest batch by default
    When the member picks the last 7 days in the range menu
    Then Test it lists the matches of those 7 days at batch level
    And picking Latest batch again reads the schedule's latest window

  @integration
  Scenario: A saved batch-level evaluation opens with its period and item
    Given a saved batch-level evaluation over conversations every week
    When the member opens its edit address
    Then the level settings show Batch, Weekly and Conversation
    And saving it again sends the same schedule

  @integration
  Scenario: Kept conditions on a batch-level evaluation say they do not apply
    Given a saved batch-level evaluation that kept the condition "Input contains refund" from its earlier setup
    When the member opens its edit address
    Then the "Only when" block still shows the condition
    And its note says a batch judges everything the query matches, so the conditions do not apply at Batch level

  @integration
  Scenario: The Batches section lists windows newest first
    Given a batch-level evaluation with a judged, a capped and a limited window
    When the member opens its Results tab
    Then the Batches section lists the windows newest first, each from its start to its end
    And the capped one reads "Capped, 120 of 312 judged"

  @integration
  Scenario: The Batches section heads its counts with what the batch judges
    Given a batch-level evaluation over traces and one over conversations
    When the member opens their Results tab
    Then the counts of each window stand under "Traces" for the one and "Conversations" for the other
    And windows that ran before the query changed keep the name of what they counted

  @unit
  Scenario: The Results tab counts a batch evaluation's items, never batches
    Given a batch-level evaluation over traces and one over conversations
    When the member opens their Results tab
    Then the judged, failed and skipped counts name traces for the one and conversations for the other

  @unit
  Scenario: The Batches section reads its windows again while it is open
    Given the Batches section of a batch-level evaluation is open
    When a window is still judging
    Then the section reads the windows again every 15 seconds
    And otherwise every minute, as often as the clock looks for a new window, so a first window shows up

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
  Scenario: A failed refresh of the Batches section keeps the windows it shows
    Given the Batches section shows a batch-level evaluation's windows
    When reading them again fails
    Then the error with a way to try again sits above the windows it already shows

  @integration
  Scenario: A trace-level evaluation has no Batches section
    When the member opens the Results tab of a trace-level evaluation
    Then no Batches section is shown

  @integration
  Scenario: Switching a saved conversation batch to Trace lists traces with the trace statement
    Given a saved weekly batch that judges conversations
    When the member switches the level to Trace
    Then Test it lists traces with the statement over traces at trace level
    And it sends no schedule and no window bounds
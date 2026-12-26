Feature: A batch-level online evaluation judges each closed window of its schedule
  Behind release_online_evaluations_editor, a batch-level online evaluation runs on a schedule
  (every hour, day or week, in a time zone) instead of on each arriving trace. Its statement reads
  FROM traces or FROM conversations, which is what one batch item is, and bounds itself with the
  period parameters {dashboard_context_period_start} and {dashboard_context_period_end}, which the
  runtime binds to the window: the time from the schedule's previous slot to the slot that just
  passed. A one-minute clock finds the windows that closed, and each window runs as one command
  per evaluation: a count pass for how many items match, then keys passes of 1,000 traces or 200
  conversations, each followed by a page pass for the variables, and every row is sent to the
  judge as an online run on its trace. The daily cap stops the paging, and the window reads
  "Capped, N of M judged". Windows the clock missed run at once. ADR-261
  (dev/docs/adr/261-online-evaluation-batch-level.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a batch-level online evaluation that runs every day at 00:00 UTC over FROM traces

  # --- Which windows run ---

  @unit
  Scenario: A window is the time between two slots of the schedule
    Given the schedule runs every day at 00:00 in Europe/Amsterdam
    When the slot of 2026-12-18 00:00 Amsterdam passes
    Then the window runs from 2026-12-17 00:00 to 2026-12-18 00:00 Amsterdam time
    And a weekly schedule's window is the 7 days before its slot

  @unit
  Scenario: A new batch evaluation runs its latest closed window at once
    Given the evaluation was saved at 15:00 and has no window yet
    When the clock ticks
    Then the window that closed at 00:00 that day runs
    And no earlier window runs

  @unit
  Scenario: The windows the clock missed run at once, oldest first, at most 7
    Given the evaluation's last window ended 10 days ago
    When the clock ticks
    Then the 7 most recent closed windows run, oldest first
    And the 3 windows before them do not run

  @unit
  Scenario: Moving the hour of a batch evaluation reads no trace twice
    Given a daily evaluation whose last window ended at 06:00
    And a member then moved its hour to 18:00
    When the clock ticks after 18:00
    Then the next window runs from 06:00 to 18:00
    And a schedule that names how many days a window reads keeps that whole length

  @unit
  Scenario: A window that already ran is not run again
    Given the window that ended at 00:00 today ran
    When the clock ticks again before the next slot
    Then no window is sent

  @unit
  Scenario: The clock sends one run per batch evaluation with a window due
    Given two batch evaluations, one whose latest window ran and one that has none yet
    When the clock ticks
    Then one run is sent, for the evaluation with a window due, up to its latest closed window

  @unit
  Scenario: Without the flag a batch evaluation runs no window
    Given release_online_evaluations_editor is off for the project
    When the clock ticks or a run for it arrives
    Then no run is sent, no window is read and nothing is recorded

  @unit
  Scenario: A suspended organization's batch evaluations judge no window
    Given nobody in the project's organization stands, since its only member is suspended
    When a run for its batch evaluation arrives
    Then no window is read, nothing is judged and nothing is recorded
    When the suspension is lifted and a run arrives
    Then the windows due by then are judged, as windows the clock missed are

  @unit
  Scenario: A batch evaluation judges no window when the organization's standing cannot be read
    Given the standing of the project's organization cannot be read
    When a run for its batch evaluation arrives
    Then the run fails so its queue retries it, and no window is claimed or judged

  # --- One window ---

  @integration
  Scenario: A window judges every trace its statement matches inside the window
    Given three traces inside the window and one trace after it, all matching the statement
    When the window runs
    Then a count pass reads 3 matching traces
    And each of the 3 traces is sent to the judge with the variables its row selected
    And the trace after the window is not sent
    And the window is recorded as judged with 3 matched

  @integration
  Scenario: A batch over conversations judges each conversation whose last trace is in the window
    Given the statement reads FROM conversations
    And two conversations whose last trace is inside the window, and one that went on after it
    When the window runs
    Then each of the two conversations is sent once, on its latest trace, with its conversation id
    And the conversation that went on after the window waits for the window its last trace is in

  @unit
  Scenario: A trace-level batch item carries the conversation its trace belongs to
    Given a statement over traces, and two matching traces of which one belongs to a conversation
    When the window runs
    Then the trace in a conversation is sent with its conversation id
    And the trace with no conversation is sent without one

  @unit
  Scenario: A window pages its keys in a stable order spread over the whole window
    Given a batch window
    When it pages its keys
    Then each page is ordered by the hash of its row ids, then the ids
    And a later page starts after the previous page's last row in that same order
    And a window read again pages the same rows in the same order

  @integration
  Scenario: A capped window judges items from the whole window, not only its start
    Given a window with traffic spread over 24 hours and more items than the cap
    When its keys are paged up to the cap
    Then the items picked come from across the 24 hours, not only its first hours
    And reading the window again picks the same items

  @unit
  Scenario: A page whose conversations cannot be read still judges its traces
    Given a statement over traces, and the conversations of a page fail to read
    When the window runs
    Then each trace of the page is still sent, without a conversation id

  @unit
  Scenario: A page refused by the LangWatchQL limit while reading its conversations sends nothing keyed by trace
    Given a statement over traces, and the page's conversations read is refused by the per-minute limit
    When the window runs
    Then no trace of the page is sent without its conversation
    And the window fails with the limit's reason

  @integration
  Scenario: The memory and Postgres batch window stores answer alike
    Given a window end claimed once
    When it is claimed again
    Then the second claim is refused, so the window runs once
    And the windows read back newest first with what they matched and sent

  @unit
  Scenario: A window pages its items with keys passes
    Given 2,500 matching traces inside the window
    When the window runs
    Then keys passes of 1,000, 1,000 and 500 traces read them, each going on after the last key read
    And a page pass reads the variables of each page before it is sent
    And every count, keys, conversations and page read counts against the project's per-minute LangWatchQL limit

  @unit
  Scenario: A window that reaches the LangWatchQL limit after it began reading waits and goes on
    Given the window sent its first page
    And the project's per-minute LangWatchQL limit refuses the next pass
    When the limit frees up
    Then the window goes on after the last trace it sent, without reading its first page again
    And a window still refused after waiting 10 minutes is left for the next tick

  @unit
  Scenario: A window judges at most 10,000 items
    Given 12,000 matching traces inside the window
    When the window runs
    Then 10,000 traces are sent to the judge
    And the window is recorded as limited, with 12,000 matched

  @unit
  Scenario: The daily cap stops a window between pages
    Given the evaluation's daily cap is reached after the first page was sent
    When the window runs
    Then no further page is read or sent
    And the window is recorded as capped, with the items sent and the items matched

  @unit
  Scenario: A window whose evaluation is already capped sends nothing
    Given the evaluation reached its daily cap today
    When the window runs
    Then no item is sent
    And the window is recorded as capped with 0 sent

  @unit
  Scenario: The cap probe that finds the day spent records the evaluation as capped
    Given the evaluation's last judged item spent its daily cap
    When the next window asks the cap before its first page
    Then the evaluation is recorded as capped for the day, as a capped judge call records it

  @unit
  Scenario: The daily cap does not stop a window of a query-engine evaluation
    Given the evaluation runs a query engine, which calls no judge
    And its daily cap reads as spent
    When the window runs
    Then every matching item is sent and the window is recorded as judged

  @unit
  Scenario: A page the project's LangWatchQL limit refuses leaves the window for the next tick
    Given the project is past its per-minute LangWatchQL limit
    When the window runs
    Then nothing is recorded for the window
    And the next tick runs it again

  @unit
  Scenario: A statement that fails is recorded as a failed window and not retried
    Given the statement fails in ClickHouse with a column error
    When the window runs
    Then the window is recorded as failed with a reason the member can act on
    And a refusal keeps its own message, while any other error points to Test it, never its raw text
    And the next tick does not run it again

  @unit
  Scenario: The log of a failed window does not hold the member's statement
    Given ClickHouse refuses the statement and quotes it in its answer
    When the window runs
    Then the log line names ClickHouse's error type
    And the statement is nowhere in the line

  @unit
  Scenario: A window that fails after it began sending keeps what it matched and sent
    Given the window counted 3,000 matching traces and sent its first page of 1,000
    When the next keys pass fails
    Then the window is recorded as failed with 3,000 matched and 1,000 sent

  @unit
  Scenario: A window still running after an hour is recorded as taking longer than an hour
    Given a window of the evaluation was claimed over an hour ago and never finished
    When the evaluation's next run starts
    Then that window is recorded as crashed, apart from a window that failed
    And a member reads it as failed with "Took longer than an hour"

  @unit
  Scenario: The clock records a window stuck for over an hour even when no new window is due
    Given a daily evaluation's latest window was claimed over an hour ago and never finished
    When the clock ticks before the evaluation's next slot
    Then that window is recorded as crashed with "Took longer than an hour"
    And it is not run again

  @unit
  Scenario: An evaluation deleted or turned off before its window runs records nothing
    Given the evaluation was turned off after the clock sent its window
    When the window runs
    Then nothing is read, sent or recorded

  # --- The judged run ---

  @unit
  Scenario: A batch item is judged with the variables its row selected
    When a batch item is prepared for its run
    Then it is judged with the variables the window's page pass read
    And it is never sampled out, since a batch judges every item it matched
    And it is never queued for the micro-batch

  @unit
  Scenario: A batch item whose evaluation moved off batch level is dropped
    Given the evaluation was moved to trace level after the window ran
    When a batch item is prepared for its run
    Then it is dropped with no run

  @unit
  Scenario: A batch item's run records its window
    When a batch item is judged, skipped or fails
    Then its run in evaluation_runs carries the end of its window
    And a run at trace or conversation level carries no window

  # --- What a batch item's run stores of its inputs (ADR-267) ---

  @unit
  Scenario: A batch item's run stores only a preview of its inputs and the item they came from
    When a batch item is judged
    Then its run stores a preview of at most 16 KiB of its inputs, never the inputs themselves
    And the preview sits in the stored-object marker with no object, as an oversized input's does
    And the marker names the item's trace, its conversation, its evaluation and its window
    And nothing is uploaded to object storage, however large the inputs are
    And this holds when inline offloading is switched off by the operator

  @unit
  Scenario: A run at trace or conversation level keeps its inputs as before
    When a trace-level run is judged with inputs under 1 MiB
    Then its run stores the inputs inline, as the judge saw them

  @unit
  Scenario: A batch item's full inputs are read again from its trace or conversation
    Given a batch item's run stored only its preview
    When its inputs are read, by the trace drawer or a dataset row
    Then the evaluation's statement is read again for that item inside its window
    And the inputs are the variables that read selects, in full
    And over conversations the read is bound to the item's conversation

  @unit
  Scenario: A saved batch evaluation keeps running in a project that restricts tool calls
    Given a batch evaluation whose query selects tool calls, in a project that restricts them
    When a window is due
    Then its items are sent, as they are without the restriction

  @unit
  Scenario: Only a background job reads a batch item's tool calls again under a tools restriction
    Given a batch item whose query selects tool calls, in a project that restricts them
    When an automation's dataset row reads its inputs
    Then the inputs are read again in full
    And when a person opens the item, the preview is answered instead

  @integration
  Scenario: A window's items store previews and read their full inputs back over ClickHouse
    Given a window over traces whose inputs are 100 KiB each
    When its items are judged and their results reported
    Then each result stores at most about 16 KiB of inputs
    And reading an item's inputs again answers its 100 KiB of variables in full

  @unit
  Scenario: A batch item whose inputs cannot be read again shows its preview
    Given a batch item's run stored only its preview
    And its evaluation was deleted, or the read fails or is refused by the LangWatchQL limit
    When its inputs are read
    Then the preview is answered, marked as preview only

  @unit
  Scenario: A dataset row from a batch result waits for its inputs instead of writing none
    Given an automation adds a batch result to a dataset with its variables
    When reading the result's inputs again is refused by the LangWatchQL limit or fails
    Then the read throws, so the job is retried and no row is written without its variables
    And when the evaluation was deleted, the row gets no variables, as for inputs that are gone

  @unit
  Scenario: The previous release reads a batch item's stored inputs as a preview
    Given a batch item's run stored only its preview
    When a release from before the change reads its inputs
    Then it reads the marker as a preview with no object to fetch
    And the trace drawer shows that preview

  @unit
  Scenario: Each judged, capped, skipped or failed batch item counts toward its window
    When the items of a window are judged, skipped for the daily cap or a budget, skipped for another reason, or fail
    Then the window's counts, read from the runs that carry the window, are judged, capped, skipped and failed
    And a daily cap or budget skip is told apart by its reason code, daily_cap_reached or budget_exceeded, not by its text
    And only a run that ended with an error counts as failed
    And an item skipped before its judge call, such as for missing safety credentials, counts as skipped

  @unit
  Scenario: A batch item judged again counts once, as its latest outcome
    Given a batch item's run failed
    When the window is released and its item is sent again under a new evaluation id and judged
    Then the window counts that trace once, as judged

  @integration
  Scenario: A window's counts are read from evaluation_runs in one statement
    Given runs of two windows of the evaluation, one replayed and one capped, and a run of another evaluation
    When the counts of the listed windows are read
    Then each window counts each trace once, as its latest run, and a cap skip as capped
    And a window with no runs reads no counts
    And another evaluation's or another project's runs are never counted

  # --- The settled fact (ADR-263) ---

  @unit
  Scenario: A finished window is recorded as settled once every sent item has a result
    Given a window finished as judged after sending 3 traces
    And only 2 of them have a run that carries the window
    When the clock ticks
    Then nothing is recorded for the window yet
    When the third trace's run lands and the clock ticks twice
    Then the window is recorded as settled once
    And the fact carries its status, matched and sent, its judged, capped, skipped and failed counts
    And how many judged traces passed of those with a pass or fail, and their average score

  @unit
  Scenario: A window whose items never all settle is recorded as settled 15 minutes after it finished
    Given a window finished with 1 of its 3 sent traces judged
    When the clock ticks 15 minutes after it finished
    Then it is recorded as settled with the counts it has

  @unit
  Scenario: A failed window is recorded as settled at once with its reason
    Given a window recorded as failed with "Took longer than an hour" after it sent nothing
    When the clock ticks
    Then it is recorded as settled at once, as failed with that reason

  @unit
  Scenario: Only recent windows of projects with the flag are recorded as settled
    Given a window that finished over 2 hours ago, and one in a project with the flag off
    When the clock ticks
    Then neither is recorded as settled

  @unit
  Scenario: A settled fact recorded twice is one event
    When the settled fact of a window is sent twice, as a tick after a lost mark sends it
    Then both carry one key, the evaluation and the window's end, so one event is recorded
    And another window of the same evaluation has a key of its own

  @integration
  Scenario: A window's verdicts are read from evaluation_runs with its counts
    Given judged runs of two windows, some passed, some failed and some with a score
    When the counts of the windows are read
    Then each window reads how many judged traces passed of those with a pass or fail
    And how many were scored and the sum of their scores, each trace at its latest run

  @integration
  Scenario: The memory and Postgres batch window stores list the finished windows not reported yet
    Given three finished windows of an evaluation and one still running
    When the windows finished since a time are listed
    Then the finished ones since then come back oldest first, the running one left out
    And a window marked reported is no longer listed

  # --- Reading the windows ---

  @unit
  Scenario: The windows of a batch evaluation are listed newest first with their counts
    Given three windows ran, the last one capped after 120 of 312 matched items were judged
    When a member reads the evaluation's batches
    Then they come newest first, each with its start, end, status and counts
    And the capped one says 120 judged of 312 matched

  @unit
  Scenario: A window none of whose runs carries it reads no judged items
    Given a window with no run that carries it, such as one whose results have not landed yet
    When a member reads the evaluation's batches
    Then that window keeps what it matched and sent, and reads 0 judged, capped, skipped and failed

  @unit
  Scenario: A window whose runs passed their retention says its results are gone
    Given a window that sent items, finished 7 or more days ago and has no run left that carries it
    When a member reads the evaluation's batches
    Then the window is marked as one whose results are no longer kept
    And a window that finished later, sent nothing or still has a run is not marked

  @unit
  Scenario: Reading the batches needs the editor flag and evaluations:view
    Given release_online_evaluations_editor is off
    When a member reads the evaluation's batches
    Then the read is refused as the results read is

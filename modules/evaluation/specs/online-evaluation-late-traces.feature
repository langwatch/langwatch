Feature: Online evaluations judge traces that arrive late
  As someone running online evaluations
  I want a trace that reaches LangWatch hours or days after it ran to be judged like any other
  So that a delayed upload, an offline client or a slow queue leaves no gap in my results

  A trace is judged when it arrives at most three days after it started. The
  limit is one constant for every online evaluation, with no setting. A daily
  cap, where one is set, limits what an import can cost; without one every trace
  within the three days is judged. A trace's age is measured when it arrives, so
  time it spends in our queues never counts against it. The one-minute
  micro-batch reads the same three days before a queued trace's arrival.

  A trace event delivered more than a day after it was written starts nothing.
  Rebuilding projections never runs the trigger at all
  (packages/eventing/specs/eventing-framework.feature).

  Rule: A trace is judged when it arrives at most three days after it started

    @integration
    Scenario: A trace that arrives within three days of its start is queued for evaluation
      Given traces that started 23 hours, 30 hours and 71 hours before they arrived
      When the evaluation trigger runs on each
      Then each is queued for the project's online evaluations

    @integration
    Scenario: A trace that arrives more than three days after its start is not queued
      Given traces that started 73 hours and six months before they arrived
      When the evaluation trigger runs on each
      Then nothing is queued

    @integration
    Scenario: The conversation of a trace that arrives late is queued
      Given a conversation-level evaluation
      And a trace of a conversation that started 30 hours before it arrived
      When the evaluation trigger runs
      Then the end of its conversation is queued once

    @integration
    Scenario: The micro-batch judges a queued trace that arrived within three days of its start
      Given queued traces that started 23 hours, 30 hours and 71 hours before they arrived
      When the one-minute micro-batch runs
      Then each is judged

    @integration
    Scenario: A conversation uploaded late in one go is judged once, with every turn
      Given three turns of one conversation uploaded together 30 hours after they ran
      When the one-minute micro-batch runs
      Then the conversation is judged once, on its last trace, with all three turns

    @integration
    Scenario: A late trace is judged on every span it has
      Given a trace whose spans started 71 hours, 48 hours 10 minutes and 47 hours 50 minutes before it arrived
      When its evaluation reads the trace's spans and events
      Then it reads all three spans

  Rule: Time spent in our own queues never counts against a trace

    @integration
    Scenario: A trace whose event waited over an hour in our queues is still queued for evaluation
      Given a trace whose event waited 61 minutes before the trigger ran
      When the evaluation trigger runs
      Then the trace is queued for the project's online evaluations

    @integration
    Scenario: A trace that passes the limit while it waits in our queues is still queued
      Given a trace that arrived just under three days after it started
      And whose event then waited 30 minutes before the trigger ran
      When the evaluation trigger runs
      Then the trace is queued for the project's online evaluations

    @unit
    Scenario: A trace whose origin is settled after it passed the limit is still queued
      Given a trace that arrived one minute before it was three days old
      And whose origin was settled five minutes after it arrived
      When the evaluation trigger runs on the origin resolution
      Then the trace is queued for the project's online evaluations
      And so is one whose summary was first written after it waited in our queues
      And so is one that also got another span past the limit while it waited

    @integration
    Scenario: A judge that is briefly unavailable is tried again on a trace that arrived late
      Given a trace that started 20 hours before it arrived, with or without its origin
      When the judge is unavailable on the evaluation's first attempt
      Then the next attempt is queued

  Rule: Old events never judge a trace again

    @unit
    Scenario: A trace event delivered more than a day after it was written starts no evaluation
      Given a span event and an origin resolution written over 24 hours ago on a recent trace
      When either is delivered to the evaluation trigger again
      Then no evaluation is dispatched

    @unit
    Scenario: A topic assignment on a recent trace starts no evaluation
      Given a topic-assigned event written just now on a recent trace
      When it reaches the evaluation trigger
      Then no evaluation is dispatched

    @unit
    Scenario: A project's stored trace history delivered to the trigger again starts no evaluation
      Given span events and origin resolutions written from 25 hours to six months ago
      And their traces' summaries were just rebuilt
      When every one of them is delivered to the evaluation trigger again
      Then no evaluation is dispatched

    @unit
    Scenario: A trace event from the previous release, without its write time, is judged by its arrival
      Given a span event that names no write time
      When it arrived just now on a trace that started 30 hours earlier
      Then the evaluation trigger accepts it
      And the same event is declined once it arrived over 24 hours ago

  Rule: Results say how many traces arrived too late

    The count is read from the stored spans' write time when the results are
    read, so no counter is written per trace. It counts a project's traces, not
    only the ones an evaluation's query would have matched.

    @integration
    Scenario: Traces that arrived more than three days after they started are counted once each
      Given a project with a trace that arrived 5 days late over two spans
      And a trace that arrived 2 days late
      And a trace that arrived on time and got another span 5 days later
      And another project with a trace that arrived 5 days late
      When the project's late traces are counted over the last week
      Then 1 trace arrived too late

    @integration
    Scenario: A late trace is counted from the moment asked for
      Given a trace that arrived too late two days ago and one that did an hour ago
      When late traces are counted since a week ago and since yesterday
      Then the counts are 2 and 1

    @integration
    Scenario: Traces whose summaries were rebuilt are not counted as late
      Given a trace that arrived on time a month ago
      And its summary was rebuilt today
      When the project's late traces are counted over the last week
      Then no trace arrived too late

    @integration
    Scenario: A late trace whose logs arrived before its spans is counted
      Given a trace whose summary was first dated by a log when it arrived
      And whose first span started 5 days before that
      And a trace whose log arrived 8 days ago, on time, and whose spans arrived today
      When the project's late traces are counted over the last week
      Then 2 traces arrived too late

    @integration
    Scenario: A trace that arrived in time and got an older span later is not counted as late
      Given a trace whose first span arrived within the limit
      And a second span that started longer ago arrived an hour later
      When the project's late traces are counted over the last week
      Then no trace arrived too late

    @unit
    Scenario: The Results tab carries how many traces arrived too late since the evaluation was created
      Given an evaluation on arriving traces created halfway through the window
      When the Results tab reads the window
      Then it carries the traces that arrived too late since the evaluation was created

    @unit
    Scenario: The list carries late traces only for evaluations that judged nothing this week
      Given an evaluation that judged traces this week and one that did not
      When the viewer opens the online evaluations list
      Then only the second carries how many traces arrived too late
      And a list whose evaluations all judged something reads no late traces

    @unit
    Scenario: An evaluation that does not judge arriving traces carries no late traces
      Given a paused evaluation, a guardrail and a batch-level evaluation
      When the viewer opens the online evaluations list
      Then none of them carries late traces

    @unit
    Scenario: Results are still read when the late traces cannot be counted
      Given the late traces read fails
      When the list and the Results tab are read
      Then both answer without a late traces count

    @unit
    Scenario: Results do not wait for a slow count of late traces
      Given the late traces read does not answer
      When the list and the Results tab are read
      Then both answer without a late traces count

  # ADR-261 §11. A batch evaluation reads each window once, just after it closes, so its late
  # traces are looked for when its next window is due and judged in the window they started in.
  Rule: A batch evaluation judges a late trace in the window it started in

    @integration
    Scenario: A batch evaluation judges a trace that arrived after its window ran
      Given a batch evaluation that runs every day, every hour or every week
      And a trace that arrived after the window it started in was judged
      When the evaluation's next window is due
      Then the trace is judged once, as an item of the window it started in

    @integration
    Scenario: The traces that arrived after a window was read are found by when they were stored
      Given a window read just after it closed
      When its late traces are looked for
      Then a trace of the window stored after the read is found, once
      And a trace stored before the read is not
      And a trace that arrived more than three days after it started is not
      And a trace that arrived over a day before the read, its summary rebuilt after it, is not

    @integration
    Scenario: A late trace of a summary without its first arrival is found by its first write
      Given a trace summary stored by a release that did not record the first arrival
      When the late traces of its window are looked for
      Then the time its summary was first written counts as its arrival

    @unit
    Scenario: A late trace that its window already judged is not judged again
      Given a trace whose summary was stored while its window was being read
      And that already has a result in that window
      When the evaluation's next window is due
      Then the trace is not sent to the judge again

    @unit
    Scenario: A window counts the late traces it judged
      Given a window that matched and sent 1 trace
      When a late trace of that window is judged
      Then the window reads 2 matched and 2 sent
      And its earlier status, times and settled mark stay as they were

    @unit
    Scenario: A late trace sent twice counts once
      Given a late trace that was sent to the judge and has no result yet
      When the run starts again and sends it again
      Then the window's matched and sent grow by it once

    @unit
    Scenario: A late trace whose run stops as it is sent counts once
      Given late traces of a window, one of which the queue refuses
      And another whose result is stored before the next run
      When the evaluation's next run sends the one that was refused
      Then the window's matched and sent grow by each of them once
      And a trace the window could not count is not sent until it can

    @unit
    Scenario: A late trace a spent cap refused after it was sent is judged again
      Given a late trace that was sent, and then skipped because the daily cap was spent
      And its window's late traces were read to their end
      When a run of the evaluation is due once the cap has room
      Then the trace is judged again in its window, at most once a day
      And the window's matched and sent stay as they were
      And a trace the window's own run sent is not judged again

    @integration
    Scenario: A late trace the monthly maximum of PII checks refused is not sent again
      Given a late trace that was sent, and then skipped because PII checks reached their monthly maximum
      When the late traces to send again are looked up
      Then it is not among them, so it stays unchecked and nothing is billed for it next month

    @unit
    Scenario: Late traces a spent cap refused are sent after the window that is due
      Given a late trace that was sent, and then skipped because the daily cap was spent
      When the evaluation's next window is due
      Then the window's own traces are sent first
      And the refused trace is sent after them, under a job of that day
      And it waits for the next run that sends refused traces when the project's query limit refuses its read

    @unit
    Scenario: Refused late traces are sent in the last run of the day
      Given an evaluation with several windows a day
      And a late trace that was sent, and then skipped because the daily cap was spent
      When a window is due that is not the last one of the UTC day
      Then the refused trace is not sent, so the day's other windows keep the cap
      And it is sent after the last window of that day
      And an evaluation with one window a day, or fewer, sends it after every window

    @unit
    Scenario: The read of refused late traces waits for the query limit
      Given a late trace that was sent, and then skipped because the daily cap was spent
      And the window that is due uses up the project's query limit
      When the limit refuses the first read of the refused trace and allows the next one
      Then the refused trace is sent in the same run

    @unit
    Scenario: New late traces are judged when the refused ones cannot be looked up
      Given a late trace that was not sent yet
      And the lookup of the late traces a spent cap refused fails
      When the evaluation's next window is due
      Then the late trace and the window that is due are judged

    @integration
    Scenario: A batch item sent again counts once in the results
      Given a batch evaluation that sent a trace again in its window, refused or judged before
      And a window over conversations that judged a conversation again
      When the results are read
      Then each item counts once per window, at its latest run
      And the cost of every run is counted
      And the list counts the runs of the project's other evaluations as before
      And a ClickHouse without the window column yet counts every run

    @unit
    Scenario: The results count each window in the unit it was judged in
      Given a window judged by trace, with two traces of one conversation
      And a later window judged by conversation
      When the Results tab and the list are read
      Then the first window counts both traces and the second counts the conversation once

    @unit
    Scenario: The memory and Postgres batch window stores name each window's unit alike
      Given windows of two evaluations, some over conversations
      When the units of the windows that ended in a range are listed
      Then each evaluation's windows in the range come back oldest first with their unit

    @integration
    Scenario: The late items a spent cap refused are read from evaluation_runs
      Given late items of a window, some refused by a spent cap or budget and one judged after that
      When the refused ones among them are looked up
      Then each is named by its trace, a conversation by the trace of its latest run
      And the one judged after it was refused is not

    @unit
    Scenario: A late trace is found behind many that are not sent
      Given a window with room for 2 more items
      And 5 traces stored since its last read that it judged already or its query leaves out
      When a late trace of that window is looked for with them
      Then the late trace is judged

    @integration
    Scenario: A conversation judged again in its window counts once, at its latest result
      Given a batch evaluation over conversations that judged a conversation in its window
      When a late trace makes the conversation judged again in that window
      Then the window's matched and sent stay as they were
      And its counts read only the conversation's latest result

    @unit
    Scenario: Late traces kept out are judged by the next run that can
      Given late traces that a spent cap, a failed read or a full read kept from the judge
      When a later run of the evaluation is due and can judge them
      Then they are judged in their window, however long ago the last complete run was
      And a window judged up to three days past its end is not looked at again

    @unit
    Scenario: A full read of one window's late traces goes on in the next run
      Given a window with more late traces than one run reads
      When the evaluation's next two windows are due
      Then the second run goes on after the last trace the first one read
      And the window's late traces count as judged up to when the first of the two runs began

    @unit
    Scenario: A late read the query limit stops inside a window goes on from there
      Given a window with more than one page of late traces
      And the project's query limit is reached after the first page
      When the evaluation's next run can read again
      Then it judges only the traces after that page
      And the window's late traces count as judged up to when the first of the two runs began

    @unit
    Scenario: A cap spent inside a window leaves its other late traces for the next run
      Given a window with more than one page of late traces
      And the daily cap is spent after the first page
      When the evaluation's next run can judge again
      Then it judges every late trace of the window that has no result

    @unit
    Scenario: Every window that waits for its late traces is looked at
      Given an evaluation with more than 1,000 windows in the last 70 days
      And the oldest one's late traces were not judged yet
      When the evaluation's next window is due
      Then the late traces of the oldest window are judged

    @unit
    Scenario: A late trace too large to read leaves the others of its page judged
      Given late traces read in one page, one of them too large to read
      When the evaluation's next window is due
      Then every other late trace of the page is judged

    @unit
    Scenario: A window's items stay traces when its evaluation moves to conversations
      Given a window judged by trace, with two traces of one conversation
      When the evaluation's query is changed to read conversations
      Then the window still counts both traces
      And a late trace adds one item to it

    @unit
    Scenario: A window an older release recorded keeps counting traces
      Given a window recorded without its unit, by a release that counted traces
      And an evaluation whose query reads conversations
      When a late trace of a conversation judged in that window is judged
      Then the window's matched and sent grow by the trace

    @unit
    Scenario: A conversation and a trace with the same id count apart
      Given a window that counts conversations
      And a conversation and a trace without one that have the same id
      When both are judged in the window
      Then they count as two items
      And a run whose conversation id is empty counts as its trace

    @integration
    Scenario: A late trace belongs to the window that holds its stored date
      Given a trace that started before midnight and is stored under a date after it
      When the late traces of both days are looked for
      Then it is found for the second day, whose query reads it

    @unit
    Scenario: A window an older release recorded takes late traces for three days
      Given a window without a record of when its late traces were judged
      When the evaluation's next window is due
      Then the window is looked at from its own start when it ended in the last three days
      And an older one is not

    @unit
    Scenario: The memory and Postgres batch window stores add late items alike
      Given three windows of an evaluation, the latest capped with 3 of 5 sent
      When the windows ending after a time are listed, and 2 items are added to the latest
      Then the windows after that time come back oldest first
      And the latest reads 7 matched and 5 sent, everything else as it was, its settled mark too
      And adding one of them again with a new one adds only the new one
      And its late traces are read from its claim until a run marks how far it got

    @unit
    Scenario: A conversation is judged again only when its latest trace arrived late
      Given a batch evaluation over conversations
      And two late traces, one the latest of its conversation and one in the middle of another
      When the evaluation's next window is due
      Then only the conversation whose latest trace arrived late is judged, with every turn

    @unit
    Scenario: Late traces stop at the evaluation's limits
      Given an evaluation whose daily cap is spent, or a window that already judged 10,000 items
      When the evaluation's next window is due
      Then no late trace is sent to the judge

    @unit
    Scenario: A window that failed takes no late traces
      Given a window that failed or is still running
      When the evaluation's next window is due
      Then its late traces are not looked for

    @unit
    Scenario: Late traces that cannot be read do not stop the window that is due
      Given the read of late traces fails
      When the evaluation's next window is due
      Then that window is judged as usual
      And when the project's query limit refuses the read, both wait for the next tick

    @unit
    Scenario: Topic clustering leaves late traces out of the topics it already grouped
      Given a topic clustering evaluation, which groups a whole window at once
      And a trace that arrived after its window was grouped
      When the evaluation's next window is due
      Then the late trace is not grouped

    @integration
    Scenario: The traces a window already has results for are read from evaluation_runs
      Given runs of an evaluation in two windows
      When the results of one window are looked up for a list of traces
      Then only the listed traces with a run in that window are returned
      And a run stored on the day it was judged is found like one stored on its window's day

  Rule: A batch result is dated on its window

    @integration
    Scenario: A batch item's result is stored on its window's day
      Given a batch item of a window that ended 16 hours ago
      When it is judged now
      Then its result is stored on the last millisecond of its window
      And a trace-level result is stored on the end of its trace, as before

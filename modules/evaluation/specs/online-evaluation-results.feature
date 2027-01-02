Feature: Online evaluation results in the list and the Results tab
  As someone running online evaluations
  I want each evaluation's runs, result and cost a day in the list, and its results over any window
  So that I see which evaluation fails, what it costs, and whether a new version changed its result

  The online evaluations list reads the last seven days of every online
  evaluation in the project with one ClickHouse statement over
  evaluation_runs: runs, the result (pass rate, mean score or label share) and
  cost per day from the CostUsd each run recorded, the share of the judge's
  input tokens the prompt cache served (ADR-249), plus when a capped
  evaluation runs again. The Results tab reads one evaluation over any window
  up to 400 days: a chart by hour, day or week, split by evaluator version, the
  label share and the score spread. Both count each run at its latest
  revision, only runs whose origin is online or backfill, and bucket a run by
  when it was scheduled, in the reader's time zone. Both answer only while
  release_online_evaluations_editor is on for the project.
  See dev/docs/adr/245-online-evaluation-results.md.

  Background:
    Given a project with the online evaluations editor on
    And a viewer who may view the project's evaluations

  Rule: The list reads every online evaluation's week from one statement

    @integration
    Scenario: The list reads runs, result and cost per day for every evaluation at once
      Given a pass or fail evaluation, a scored evaluation and a category evaluation with runs this week
      When the viewer opens the online evaluations list
      Then one statement reads the runs of all three
      And each evaluation has its runs, its result and its cost for each day

    @unit
    Scenario: A day without runs counts zero runs and no result
      Given an evaluation that ran on only one day of the week
      When the viewer opens the online evaluations list
      Then every other day counts 0 runs
      And every other day carries no pass rate

    @unit
    Scenario: Cost and runs per day are spread over the days the evaluation could run
      Given an evaluation created two days ago that cost 1 US dollar since
      When the viewer opens the online evaluations list
      Then its cost per day is 0.5 US dollars, not a seventh of it

    @unit
    Scenario: A backfilled week is not read as one day's cost
      Given an evaluation created an hour ago whose backfill judged traces from five days ago on
      When the viewer opens the online evaluations list
      Then its cost and runs per day are spread over those five days

    @unit
    Scenario: The list says when each evaluation last ran
      Given an evaluation that judged yesterday's trace yesterday
      And it judged a trace of three days ago an hour ago, in a backfill
      And an evaluation without a run this week
      When the viewer opens the online evaluations list
      Then the first last ran an hour ago and the second has no last run

    @unit
    Scenario: The list reads why an evaluation skipped everything only when it judged nothing
      Given one evaluation that skipped all its runs this week and one that judged some and skipped others
      When the list's summaries are read
      Then the first carries its most common skip reason
      And the second carries none

    @unit
    Scenario: The list reads the code a skip was stored with beside its text
      Given one evaluation whose skipped runs stored a code and one whose skipped runs are older than the code
      When the list reads the week
      Then the first carries its skip's code
      And the second carries its skip's text and no code

    @unit
    Scenario: A caller who may not read captured content or tool calls reads no skip reason
      Given an evaluation that skipped all its runs this week
      And a caller whose captured content or tool calls are hidden
      When the list's summaries are read
      Then its skipped runs are counted and no reason is read

    @unit
    Scenario: A skip reason that is slow to read never holds back the list
      Given several evaluations that skipped all their runs this week
      When one of their skip reasons takes too long to read
      Then the list answers with every evaluation's counts and the reasons already read
      And only a few reasons are read at once

    @unit
    Scenario: A new evaluation's first hour is not multiplied into a day
      Given an evaluation created an hour ago that ran 10 times
      When the viewer opens the online evaluations list
      Then it runs 10 times a day

    @unit
    Scenario: Runs that recorded no cost leave the cost unknown, not zero
      Given an evaluation whose runs recorded no cost
      When the viewer opens the online evaluations list
      Then its cost per day is unknown

    @unit
    Scenario: The list reports the share of judge input the prompt cache served
      Given an LLM judge evaluation whose runs sent 4000 input tokens this week, 3000 of them read from the prompt cache
      When the viewer opens the online evaluations list
      Then its prompt cache share is 75 percent

    @unit
    Scenario: An evaluation whose runs recorded no judge tokens has no prompt cache share
      Given an evaluation whose runs recorded no judge input tokens
      When the viewer opens the online evaluations list
      Then its prompt cache share is unknown

    @integration
    Scenario: The prompt cache share is summed from the token columns ClickHouse stores
      Given runs this week that recorded judge input and cache read tokens
      When the viewer opens the online evaluations list
      Then the evaluation's prompt cache share is the cache read tokens over the input tokens
      And a ClickHouse without the token columns yet reads no prompt cache share

    @unit
    Scenario: A capped evaluation shows when it runs again
      Given an evaluation that reached its daily cap until tomorrow
      When the viewer opens the online evaluations list
      Then the evaluation reads as capped until tomorrow

    @unit
    Scenario: An evaluation whose budget has room again is not shown as stopped
      Given an evaluation a budget stopped until next month, whose budget was raised since
      When the viewer opens the online evaluations list before another trace arrives
      Then the evaluation does not read as stopped
      But it still does when the budget cannot be read

    @unit
    Scenario: An evaluation no limit can stop is not shown as stopped
      Given an evaluation a budget stopped until next month
      When it is switched to a check that calls no model, a query or a guardrail
      Then the online evaluations list does not show it as stopped, before another trace arrives

    @unit
    Scenario: A stopped evaluation shows the date of the budget that stops it now
      Given an evaluation a budget stopped until next month, whose budget was raised since
      And its own daily cap is spent
      When the viewer opens the online evaluations list
      Then it reads as stopped until tomorrow
      But it still reads as stopped until next month while that budget cannot be read

    @unit
    Scenario: A retired check's stop is read on the model that judges it
      Given a retired check stopped until next month by the budget of the model that judges it
      When the viewer opens the online evaluations list
      Then it still reads as stopped until next month, whatever model it was saved with

    @unit
    Scenario: A slow budget does not hold the list back
      Given two stopped evaluations, one whose budget does not answer in time and one with room again
      When the viewer opens the online evaluations list
      Then the first still reads as stopped and the second does not

    @unit
    Scenario: A stop says whether only a raise ends it
      Given an evaluation that judged traces this week and is stopped by a budget
      When the viewer opens the online evaluations list
      Then the stop says it waits for a raise when the budget never resets by itself
      And says it does not when the budget resets

    @unit
    Scenario: A cap that has passed is not shown
      Given an evaluation whose cap ended an hour ago
      When the viewer opens the online evaluations list
      Then the evaluation does not read as capped

    @unit
    Scenario: The result leads with the pass rate, then the mean score, then the label share
      Given an evaluation that answered pass or fail and a score
      And an evaluation that only scored
      And an evaluation that only answered labels
      When the viewer opens the online evaluations list
      Then the first reads as a pass rate, the second as a mean score and the third as a label share

    @unit
    Scenario: A project without online evaluations reads nothing
      Given a project with no online evaluations
      When the viewer opens the online evaluations list
      Then the list is empty and no statement runs

  Rule: Only an evaluation's own online results count

    @integration
    Scenario: Audit runs are left out, online and backfill runs count
      Given an evaluation with an online run, a backfill run and an audit run
      When its results are read
      Then the online and the backfill run count
      And the audit run does not

    @integration
    Scenario: A run that recorded no origin counts as online
      Given an evaluation run written before runs recorded an origin
      When its results are read
      Then the run counts as an online run

    @unit
    Scenario: An online run is filed under its evaluation's id
      Given a project with two online evaluations
      When a trace is dispatched to them
      Then each run is filed under its evaluation's id, which the results read by

    @integration
    Scenario: A guardrail filed under the evaluation's id without an origin is left out
      Given the legacy evaluate route filed a guardrail run under the evaluation's id
      And the run was written before the route recorded an origin
      When its results are read
      Then the guardrail run is not counted

    @unit
    Scenario: An evaluate call on an online evaluation's slug is not filed under its id
      Given an online evaluation with a slug
      When the legacy evaluate route runs it without as_guardrail
      Then the run is filed under an id of its own, not the evaluation's
      And its results never count the call as an online run
      But a guardrail call on the same slug is still filed under the evaluation's id

    @integration
    Scenario: An evaluate call's run never counts, whichever evaluation id it is filed under
      Given a project with two online evaluations
      And an evaluate call reported with origin "evaluate" under the second evaluation's id
      And a guardrail call reported with origin "evaluate" under the same id
      When the results of both evaluations are read
      Then neither evaluation counts either run
      And the memory twin leaves them out the same way

    @unit
    Scenario: The legacy evaluate route reports the evaluate origin on every call
      Given an online evaluation with a slug
      When the legacy evaluate route runs it as an evaluate call and as a guardrail call
      Then each reported run carries origin "evaluate"

    @integration
    Scenario: Calls on one evaluation's slug that name another evaluation's id never count
      Given a project with two online evaluations
      When the legacy evaluate route is called on the first evaluation's slug with the second evaluation's id as evaluator_id
      And the same call is made as a guardrail
      Then every run is stored with origin "evaluate"
      And neither evaluation counts any of the runs

    @integration
    Scenario: Only a run's latest revision counts
      Given a run that failed and was then corrected to a pass
      When its results are read
      Then the run counts once, as a pass

    @integration
    Scenario: Another project's runs are never read
      Given another project with runs under the same evaluation id
      When the viewer's project results are read
      Then none of the other project's runs count

    @integration
    Scenario: A ClickHouse without the result columns yet reads its runs as online, unversioned and uncosted
      Given the project's ClickHouse does not have the origin, version and cost columns yet
      When its results are read
      Then every run counts as online, under no version, with its cost unknown

  Rule: The Results tab reads one evaluation over any window

    @unit
    Scenario: The chart's bucket follows the window's length
      Given windows of one day, thirty days and a year
      When the Results tab reads each
      Then the day is charted by the hour, the thirty days by the day and the year by the week

    @unit
    Scenario: Days are cut in the reader's time zone
      Given a viewer in São Paulo
      When the Results tab reads a week
      Then each day starts at midnight in São Paulo

    @unit
    Scenario: An unknown time zone reads as UTC
      Given a viewer whose time zone is not a known zone
      When the Results tab reads a week
      Then each day starts at midnight UTC

    @unit
    Scenario: An offset instead of a time zone reads as UTC
      When the list is read with the time zone "+03:00"
      Then its days are cut in UTC

    @unit
    Scenario: Every run lands on the chart across a half-hour clock change
      Given the reader is in Australia/Lord_Howe, whose clock moves by half an hour
      When the Results tab charts the day of the change by the hour
      Then every run's hour is one of the chart's buckets

    @unit
    Scenario: A label named like an object property counts like any other
      Given a category evaluation answered the labels "constructor" and "__proto__"
      When their counts are added
      Then both labels are counted in full

    @integration
    Scenario: The chart is split by evaluator version
      Given an evaluation that ran on version 7 and then on version 8
      When the Results tab reads the window
      Then each version has its own result, its own chart and the time it first ran
      And the whole chart counts both versions together

    @integration
    Scenario: A category evaluation reads as label shares
      Given an evaluation that answered labels
      When the Results tab reads the window
      Then it reads the share of each label, most common first

    @integration
    Scenario: Scores are spread over ten equal bins
      Given an evaluation that scored from 0 to 1
      When the Results tab reads the window
      Then the scores are counted in ten equal bins from the lowest to the highest

    @unit
    Scenario: Every score the same fills one bin
      Given an evaluation whose every score is 1
      When the Results tab reads the window
      Then the score spread is one bin holding every score

    @unit
    Scenario: An evaluation that never scored has no score spread
      Given an evaluation that only answered pass or fail
      When the Results tab reads the window
      Then it has no score spread

  Rule: The Results tab says why results failed or were skipped

    The read groups the window's errored results by their stored error text and
    its skipped results by their stored skip details, each result at its latest
    revision and counted as the totals count it. Key and token text is redacted
    from the whole stored text, which is then cut at 200 characters; texts that
    read the same once cut are one reason with their counts summed. The field is
    optional on the wire, so a browser of the previous release still reads it.
    The texts can quote what was judged, so a caller who may not read captured
    content or tool calls reads none.

    @unit
    Scenario: A caller who may not read captured content reads no failure reasons
      Given an evaluation with a result that failed with an error
      And a caller whose captured content is hidden
      When the caller reads the evaluation's results
      Then the failed result is counted
      And no failure reason is read

    @integration
    Scenario: The Results tab reads the most frequent error and skip reasons with their counts
      Given an evaluation whose results failed 3 times with one error, once with another, and were skipped twice for one reason
      When the Results tab reads the window
      Then the error reasons read the first error 3 times, then the other once
      And the skip reasons read the one reason twice

    @integration
    Scenario: A skip reads the code it was stored with, and an older run's skip reads without one
      Given an evaluation that skipped a run as nothing to judge before runs stored a code, and one after
      When the Results tab reads the window
      Then the two count as one skip reason with its code
      And the latest results name the code of the newer run only
      And a run that failed names the cause it was stored with

    @integration
    Scenario: A failure reason counts each result once, at its latest revision
      Given a result that first failed with an error and was then judged
      And a conversation-level result whose conversation failed twice with the same error
      When the Results tab reads the window
      Then the judged result gives no reason
      And the conversation's error counts once

    @integration
    Scenario: Only the five most frequent reasons of each kind are read, each cut at 200 characters
      Given an evaluation whose results failed with seven different errors, one of them 300 characters long
      When the Results tab reads the window
      Then it reads five error reasons, the most frequent first
      And the long one is cut at 200 characters

    @integration
    Scenario: Errors that differ only by their log reference count as one reason
      Given an evaluation whose judge call failed 4 times, each error ending with its own log reference
      When the Results tab reads the window
      Then it reads one error reason without the reference, counted 4 times

    @unit
    Scenario: A stored error carrying a key-shaped string reads without it
      Given a stored error text whose key value crosses the 200th character
      When the Results tab reads it
      Then the key value is redacted before the text is cut

    @unit
    Scenario: Texts that read the same once cut count as one reason
      Given two errors that share their first 200 characters and a third that names a key
      When the Results tab reads the window
      Then the two errors read as one reason counted twice
      And no reason shows the key text

    @unit
    Scenario: Failure reasons are withheld from a viewer who cannot read evaluator text
      Given an evaluation whose errors and skip details quote a tool result
      And a viewer who cannot see tool calls, or captured input, or captured output
      When the Results tab reads the window
      Then no failure reasons are answered, since they can quote what the viewer may not see
      And the runs and results read as for anyone else

  Rule: The Results tab lists an evaluation's latest results

    evaluations.listOnlineEvaluationLatestResults reads one evaluation's newest
    results in a window, newest first, under the same counting rules as the
    Results tab: each result at its latest revision, only online and backfill
    runs filed under the evaluation's id. Each result carries its trace, its
    conversation, when it ran, its status and verdict, score or label, and its
    details with key and token text redacted and cut at 200 characters. Each
    also carries its trace's name and duration, asked of TraceApi
    findTraceHeadlines for the listed traces only. A trace with no name reads
    no name, and a trace the trace module does not return reads neither. Details
    and error text quote what was judged, so a caller who may not read captured
    content or tool calls reads none; the verdict and the trace's name stay, as in the trace list.

    @integration
    Scenario: The latest results read newest first, up to the limit
      Given an evaluation with 12 results in the window
      When the Results tab reads its latest 10 results
      Then it reads the 10 newest, newest first, each with its trace, when it ran and its verdict

    @integration
    Scenario: A latest result reads at its latest revision and only from the evaluation's own online runs
      Given a result that first failed with an error and was then judged
      And an audit run filed under the evaluation's id
      When the Results tab reads its latest results
      Then the result reads once, as judged
      And the audit run is left out

    @unit
    Scenario: A latest result carries its trace's name and duration
      Given a result on a trace named "Reschedule" that took 192 seconds
      And a result on a trace with no name that took 840 milliseconds
      And a result on a trace the trace module does not return
      When the Results tab reads its latest results
      Then the trace module is asked for the three listed traces once
      And the first reads the trace name "Reschedule" and the duration 192000 milliseconds
      And the second reads no trace name and the duration 840 milliseconds
      And the third reads no trace name and no duration

    @unit
    Scenario: A latest result's details are redacted and cut at 200 characters
      Given a result whose details carry a key-shaped string and run past 200 characters
      When the Results tab reads its latest results
      Then the key value is redacted and the details are cut at 200 characters

    @unit
    Scenario: A caller who may not read captured content or tool calls reads no details
      Given a judged result and a result that failed with an error, both with text
      And a caller whose captured content or tool calls are hidden
      When the caller reads the evaluation's latest results
      Then each result reads its status, verdict and trace name
      And neither reads its details or error text

    @integration
    Scenario: The latest results can list only those that failed
      Given an evaluation with a passed, a failed, an errored and a skipped result
      When its latest results are read for failed ones only
      Then the failed and the errored result are listed

    @integration
    Scenario: The latest results are refused while the editor is off
      Given a project with the online evaluations editor off
      When the Results tab reads its latest results
      Then the read is refused with online_evaluations_editor_not_enabled

  Rule: The reads are refused where they cannot answer

    @unit
    Scenario: The list and the Results tab are refused while the editor flag is off
      Given a project without the online evaluations editor
      When the viewer opens the list or the Results tab
      Then both are refused as online_evaluations_editor_not_enabled
      And no statement runs

    @unit
    Scenario: A caller without cost:view reads every cost as null
      Given a viewer who holds evaluations:view but not cost:view
      When the list and the Results tab are read
      Then every cost, per day and per version, reads null
      And the runs and results read as for anyone else

    @unit
    Scenario: A flag that cannot be read fails the read instead of calling it off
      Given the editor flag lookup fails
      When the list is read
      Then the read fails with the lookup's error
      And it is not refused as switched off

    @unit
    Scenario: The Results tab is refused for an evaluation the project does not have
      Given an evaluation id from another project
      When the viewer opens its Results tab
      Then it is refused as monitor_not_found
      And no statement runs

    @unit
    Scenario: A window that ends before it starts is refused
      When the Results tab asks for a window whose end is before its start
      Then the request is refused as invalid

    @unit
    Scenario: A window longer than 400 days is refused
      When the Results tab asks for a window of 401 days
      Then the request is refused as invalid

    @unit
    Scenario: Both reads ask only for evaluations:view
      When the evaluations transport declares the list, the Results tab and its latest results
      Then each asks for evaluations:view

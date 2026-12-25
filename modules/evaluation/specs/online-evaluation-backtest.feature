Feature: Backtest an unsaved online evaluation on past traces or a dataset
  As a LangWatch user writing an online evaluation
  I want to run my unsaved draft on past traces or a labelled dataset and see where it agrees
  So that I know how far to trust it before it runs on live traces

  `evaluations.backtestOnlineEvaluationOnTraces` takes the same draft a test takes, a window in
  days (7, 30 or 90 in the editor, at most 90) and how many traces to run on (20 by default, at
  most 50). It reads the latest traces (conversations, at conversation level, by their latest
  trace) the draft's query matched in that window through the same reads, run path, deadline and
  concurrency a test takes. A preview lists up to 100, which the editor judges a few per request. Given the saved evaluation being edited, each verdict is set beside
  the latest verdict the version it runs now stored for the same trace: an older version's
  verdict answers another prompt, so it is left out. The route asks
  `evaluations:manage` and `traces:view`.

  `evaluations.backtestOnlineEvaluation` takes the same draft a test takes, a dataset, the column
  each of the draft's variables reads, and an optional column holding the expected answer. A
  dataset row has no trace, so the query is not read: each variable is the row's cell in its
  column. The draft runs on one page of the dataset's rows (the first 20 by default, at most 50 a
  request; the editor asks for the next pages in turn) through the same
  evaluator run path a test takes, with the same deadline and concurrency. Nothing is reported,
  no cap counts it, and each priced call is a Cost row of type EVALUATION_TEST naming the dataset
  row. The route asks `evaluations:manage` and `datasets:view`. ADR-244.

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario: A backtest runs the draft on each row with its variables read from the mapped columns
    Given a dataset with columns "question", "answer" and "label"
    When the member backtests the draft with input from "question" and output from "answer"
    Then the draft evaluator runs on each row with input and output read from those cells
    And each row in the answer carries its row id and the variables it was run on

  @unit
  Scenario: A moved evaluation is backtested on the fields its own mappings read
    Given a draft whose query selects no variable, an LLM judge or PII detection
    When the member backtests it on a dataset with input from "question"
    Then the draft evaluator runs on each row with input read from that cell
    And no trace is read

  @unit
  Scenario: Each verdict is compared with the expected column
    Given a dataset whose "label" column holds yes for one row and no for another
    When the member backtests a pass or fail draft with "label" as the expected answer
    Then a row whose verdict passes where the label says yes agrees
    And a row whose verdict passes where the label says no does not agree
    And the answer counts how many compared rows agreed

  @unit
  Scenario: Named answers are compared by name and scores by number
    Then a category verdict agrees with an expected cell of the same name in any case
    And a score verdict agrees with an expected cell holding the same number
    And an expected cell that is empty, or a row that errored, is not compared
    And categories named "true" and "false" are compared by name, whichever of them fails

  @unit
  Scenario: A judge that fails on true is compared by its answer
    Given a pass or fail judge whose answer true counts as a fail
    When it answers true on a row
    Then an expected cell of true, yes or 1 agrees, and false, no or 0 does not
    And an expected cell of fail or failed agrees, and pass or passed does not

  @unit
  Scenario: A topic clustering draft cannot be backtested on a dataset
    When the member backtests a topic clustering draft on a dataset
    Then the backtest is refused with online_evaluation_backtest_topics_unsupported
    And the dataset is not read

  @unit
  Scenario: Nothing is paid for when the member's permissions cannot be read
    Given reading what the member may see fails
    When the member backtests the draft on a dataset or on past traces
    Then the backtest fails before any evaluator runs

  @unit
  Scenario: Without an expected column nothing is compared
    When the member backtests the draft without an expected column
    Then every row's expected answer and agreement are empty
    And the agreement counts no compared rows

  @unit
  Scenario: A backtest reads at most the number of rows it asks for, up to 50
    Given a dataset of 80 rows
    When the member backtests the draft asking for 5 rows
    Then the draft runs on the first 5 rows
    And the answer says the dataset holds 80 rows
    And a backtest asking for more than 50 rows is refused before any read

  @unit
  Scenario: A backtest runs on the page of the dataset it asks for
    Given a dataset of 80 rows
    When the member backtests the draft asking for page 3 of 10 rows
    Then the draft runs on rows 21 to 30 and the answer says the dataset holds 80 rows
    And a page past the last row runs nothing and answers no rows

  @unit
  Scenario: A backtest is refused before any call once a budget of the project is spent
    Given a blocking budget named "Company AI" over the project is spent
    When the member backtests the draft on a dataset or on past traces
    Then the backtest is refused with online_evaluation_test_budget_spent naming "Company AI"
    And no evaluator runs and no Cost row is written

  @unit
  Scenario: Each priced call writes a test cost row naming the dataset row
    When the member backtests the draft and a call costs money
    Then a Cost row of type EVALUATION_TEST is written with the dataset and row id

  @unit
  Scenario: A member without cost view sees no cost
    Given the member does not hold cost:view
    When the member backtests the draft
    Then every row's cost and the total cost are empty

  @unit
  Scenario: A failing call is that row's error, not the whole backtest's
    Given the evaluator call fails on one row
    When the member backtests the draft
    Then that row answers as an error and the other rows keep their verdicts

  @unit
  Scenario: A dataset the project does not have is refused by name
    When the member backtests the draft on a dataset that is missing or archived
    Then the backtest is refused with online_evaluation_backtest_dataset_not_found
    And no evaluator runs

  @unit
  Scenario: A column the dataset does not have is refused by name
    When the member points a variable or the expected answer at a column the dataset does not have
    Then the backtest is refused with online_evaluation_backtest_column_missing
    And no evaluator runs

  @unit
  Scenario: Backtesting needs managing evaluations and viewing datasets
    Then the backtest route asks both evaluations:manage and datasets:view before it runs

  @unit
  Scenario: A backtest is refused while the editor is off for the project
    Given release_online_evaluations_editor is off
    When the member backtests the draft
    Then the backtest is refused with online_evaluation_test_unavailable
    And the dataset is not read

  @unit
  Scenario: A backtest on past traces reads the query's matches over the picked window
    Given traces of the last 30 days that the draft's query matches
    When the member backtests the draft on past traces over 30 days
    Then both passes read from 30 days ago
    And the draft runs on each matched trace with the variables the page pass loaded

  @unit
  Scenario: A moved evaluation is backtested on past traces with its own mappings
    Given a draft whose query selects no variable and which names its own mappings
    When the member backtests the draft on past traces
    Then the draft runs on each matched trace with the input those mappings read

  @unit
  Scenario: A backtest on past traces runs on at most the number of traces it asks for, up to 50
    Given the query matches 60 traces in the window
    When the member backtests the draft on past traces asking for 50
    Then the draft runs on the latest 50 and the answer says more matched
    And a backtest asking for more than 50 traces is refused before any read
    And a preview lists up to 100 traces, so the editor can judge them over several requests

  @unit
  Scenario: A backtest on past traces picks the newest matches, trying the last day first
    Given the last day holds fewer matched traces than the backtest asks for
    When the member backtests the draft on past traces over 30 days
    Then the newest matches are asked for over the last day, then over the 30 days
    And a last day that holds enough is not followed by a second read

  @integration
  Scenario: The newest matched traces are picked by each trace's own time, not by its id
    Given traces whose ids sort opposite to when they arrived
    When a pass asks for the newest matches of a query that selects no time
    Then it answers the traces that arrived last, the latest first, one row each
    And a trace the query does not match is left out
    And the conversation of each picked trace is read with it when asked for

  @unit
  Scenario: A batch draft's backtest reads the picked window as one period
    Given a batch-level draft whose query reads the batch's period
    When the member backtests it on past traces over 30 days
    Then the period it reads runs from 30 days ago to now, not the latest closed batch period

  @unit
  Scenario: A backtest on past traces may judge only the listed traces it names
    Given a preview that listed traces the draft's query matches
    When the member backtests the draft on two of them
    Then no keys pass runs and the draft runs on those two alone
    And each is set beside the saved evaluation's stored verdict

  @unit
  Scenario: A Test it run keeps its own 7 day window
    When the member tests the draft
    Then both passes read from 7 days ago

  @unit
  Scenario: Each verdict is set beside the saved evaluation's stored verdict on the same trace
    Given the saved evaluation stored pass on one trace and fail on another
    When the member backtests a pass or fail draft on past traces naming that evaluation
    Then the row whose verdict is still pass agrees
    And the row whose verdict turned to pass does not agree and carries the stored fail
    And the answer counts 1 of 2 agreeing

  @unit
  Scenario: Verdicts already paid for are kept when the stored ones cannot be read
    Given the draft has judged two past traces
    When the read of the stored verdicts fails
    Then both rows come back with their verdict, and neither is compared

  @unit
  Scenario: Only the saved evaluation's latest finished verdict on a trace is compared
    Given the saved evaluation judged a trace twice, and another evaluation judged it too
    Then the stored verdict is the saved evaluation's latest finished run
    And a stored verdict that was skipped or errored, or a draft row that errored, is not compared

  @unit
  Scenario: A verdict an older version stored is not compared
    Given the saved evaluation runs version 3, and version 2 judged one of the traces
    When the member backtests the draft on past traces naming that evaluation
    Then the trace version 2 judged has no stored verdict and is not compared
    And an evaluation whose evaluator keeps no versions compares every stored verdict

  @unit
  Scenario: A verdict of an evaluator the evaluation no longer uses is not compared
    Given a saved evaluation moved to another evaluator with the same version number
    When its backtest reads a trace judged before that evaluator was created
    Then the trace shows its verdict without comparing
    And so does one judged before the move, when that evaluator is older than the move

  @unit
  Scenario: A new evaluation, or a trace never judged, shows the verdicts without comparing
    When the member backtests the draft on past traces without a saved evaluation
    Then every row's stored verdict and agreement are empty
    And the agreement counts no compared rows
    And no stored verdict is read

  @unit
  Scenario: No trace matched in the window answers an empty backtest
    Given the query matches no trace in the window
    When the member backtests the draft on past traces
    Then the answer holds no rows and no evaluator runs

  @unit
  Scenario: A query that cannot be tested refuses the backtest on past traces
    Given the draft's query does not parse
    When the member backtests the draft on past traces
    Then the backtest is refused with validation_error naming the query's issues
    And no trace is read and no evaluator runs

  @unit
  Scenario: Traces not started before the deadline answer as out of time
    Given the evaluator calls take longer than the deadline
    When the member backtests the draft on past traces
    Then the calls still running answer as out of time and the traces not started are skipped

  @unit
  Scenario: A backtest whose saved evaluation cannot be read in time is refused before any call
    Given the saved evaluation or the member's protections take longer than the deadline to read
    When the member backtests the draft on past traces
    Then the backtest is refused as too slow at the deadline
    And no trace is judged, so nothing is paid for

  @unit
  Scenario: A topic clustering draft cannot be backtested on past traces
    When the member backtests a topic clustering draft on past traces
    Then the backtest is refused with online_evaluation_backtest_topics_unsupported
    And no trace is read

  @unit
  Scenario: A member without cost view sees no cost on a backtest on past traces
    Given the member does not hold cost:view
    When the member backtests the draft on past traces
    Then every row's cost and the total cost are empty

  @unit
  Scenario: Backtesting on past traces needs managing evaluations and viewing traces
    Then the past traces backtest route asks both evaluations:manage and traces:view before it runs
Feature: A long backtest of an unsaved online evaluation runs in the background
  Above 100 rows a backtest is a background run: the worker judges it a page of 10 at a time and
  keeps its progress and verdicts, so it goes on with the page closed. It judges up to 200 past
  traces or 1,000 dataset rows. Nothing is reported as an online evaluation result, and every
  priced call is a test's cost. A backtest of 100 rows or fewer is answered by its own requests
  (online-evaluation-backtest.feature). See ADR-284.

  Background:
    Given a project with the online evaluations editor on

  # Starting

  @unit
  Scenario: Starting a backtest on a dataset records the draft and the picks
    Given a dataset of 5,000 rows
    When the member starts a background backtest on its first 300 rows
    Then a run of 300 rows in 30 pages is recorded with the draft, the columns and the member
    And the answer names the run before any row is judged

  @unit
  Scenario: Starting a backtest on past traces records the traces it will judge
    When the member starts a background backtest on the latest 200 traces of the last 7 days
    Then the run holds the traces the query matched, newest first, and the window as two instants
    And no trace's text is recorded with them

  @unit
  Scenario: A backtest on past traces keeps to the conditions a match must meet
    Given the evaluation still has conditions under Only when
    When the member starts a background backtest on the latest 200 traces
    Then the run holds only traces that meet them, and its pages check them again

  @unit
  Scenario: A dataset shorter than the count is judged whole
    Given a dataset of 120 rows
    When the member starts a background backtest on its first 500 rows
    Then a run of 120 rows in 12 pages is recorded

  @unit
  Scenario: A backtest with nothing to judge is refused at the start
    Given the query matches no trace in the window, or the dataset is empty
    When the member starts a background backtest
    Then it is refused with online_evaluation_backtest_empty and no run is recorded

  @unit
  Scenario: A backtest that could not run is refused at the start
    Given the dataset is archived, lacks a picked column, or the draft clusters topics
    When the member starts a background backtest
    Then it is refused as a short backtest is, and no run is recorded

  @unit
  Scenario: A backtest is refused at the start when a budget is spent
    Given a blocking budget over the project is spent
    When the member starts a background backtest
    Then it is refused with online_evaluation_test_budget_spent naming the budget
    And no run is recorded

  @unit
  Scenario: Starting and stopping need managing evaluations, reading needs viewing them
    Then starting asks evaluations:manage, traces:view and datasets:view before it runs
    And stopping asks evaluations:manage
    And reading the run asks evaluations:view, and its rows ask datasets:view too

  # Judging

  @unit
  Scenario: The worker judges one page at a time, in order
    Given a run of 25 rows
    When the run starts
    Then page 1 is judged, then page 2, then page 3 of 5 rows
    And the run finishes after page 3

  @unit
  Scenario: A judged page keeps its rows and counts them once
    When a page of 10 rows is judged and 6 of its 8 compared rows agree
    Then the run counts 10 judged, 6 of 8 agreeing and the page's cost
    And each row keeps its verdict, reasoning, expected answer and cost

  @unit
  Scenario: A page's event holds row ids and verdicts, never text
    When a page is judged
    Then its event names each row's id, verdict and cost
    And it holds no reasoning, no expected answer and no text of the row

  @unit
  Scenario: A page delivered twice is judged and counted once
    Given a page whose rows are already judged
    When the same page is delivered again
    Then no evaluator runs and no cost is written
    And the run counts its rows once

  @unit
  Scenario: A page interrupted half way is not paid for again
    Given a worker stopped after it claimed a page's rows and before it kept their verdicts
    When the page is delivered again
    Then no evaluator runs for those rows
    And they answer as an error that says the run was interrupted, and the run goes on

  @unit
  Scenario: A page on past traces claims its rows before it pays for them
    Given a page of two past traces
    When the page is judged, then delivered again
    Then both rows are stored as claimed before the first call
    And each trace is judged once and its cost is written once

  @unit
  Scenario: A row's cost is written once, as a test's
    When a page's calls cost money
    Then each cost is an EVALUATION_TEST row whose id comes from the run and the row

  @unit
  Scenario: A failing row does not end the run
    Given the evaluator fails on one row
    When its page is judged
    Then that row answers as an error, the run counts one error and the next page is judged

  # Ending

  @unit
  Scenario: A spent budget ends the run before the next page
    Given a run whose first page is judged
    And a blocking budget over the project is spent
    When the next page is about to be judged
    Then no evaluator runs and the run ends as stopped, naming the budget and when it resets
    And the rows judged so far stay

  @unit
  Scenario: Stopping a run takes effect before the next page
    Given a run judging page 3 of 30
    When a member stops it
    Then page 3 is kept, page 4 is never judged and the run ends as stopped by a member
    And a page still being prepared when the stop is recorded is not judged either
    And a stop that comes while the page reads its rows leaves none of them claimed

  @unit
  Scenario: Stopping a run that already ended changes nothing
    Given a finished run
    When a member stops it
    Then it still reads as finished

  @unit
  Scenario: A page that cannot be judged ends the run with its reason
    Given the dataset is archived while the run is under way
    When the next page is about to be judged
    Then the run ends as failed with online_evaluation_backtest_dataset_not_found
    And the rows judged so far stay

  @unit
  Scenario: A run that stops making progress ends as failed
    Given a run whose page never answered for 15 minutes
    When the run's wake comes
    Then the run ends as failed with online_evaluation_backtest_stalled
    And a run the member had asked to stop ends as stopped instead

  @unit
  Scenario: A run the worker never got back to does not read as running
    Given a run still stored as running with no change for 30 minutes
    When a member reads it
    Then it reads as failed with online_evaluation_backtest_stalled

  # Reading

  @unit
  Scenario: The editor finds the latest run again
    Given a member started a background backtest while editing a saved evaluation
    When any member opens that evaluation again within a day
    Then its latest run is found with its progress
    And a run of a new evaluation is found only by the member who started it

  @unit
  Scenario: A run started before its evaluation was saved is found after the save
    Given a member started a background backtest on a new evaluation and then saved it
    When they open the saved evaluation again within a day
    Then the run is found, as long as the evaluation still reads the same query
    And a later run of the saved evaluation is found in its place
    And no other member finds it, and a run started after the save is left out

  @unit
  Scenario: A run on any kind of judge is found after its evaluation is saved
    Given a member started a background backtest on a new evaluation with each kind of judge
    And its failing answers and other settings are the ones the editor starts with
    When they save the evaluation and open it again within a day
    Then the run is found
    And an evaluation saved with another kind of judge does not find it

  @unit
  Scenario: A saved evaluation does not show the run of another draft on the same query
    Given a member started a background backtest on a new evaluation and left it unsaved
    When they save another new evaluation with the same query and another prompt, judge or level
    Then the saved evaluation finds no run

  @unit
  Scenario: A run says which draft it judged with
    Given a member started a background backtest on a new evaluation
    When they open a new evaluation within a day
    Then the run is found with the query, the level and the judge it was started with

  @unit
  Scenario: A run answers how its rows were judged
    Given a run whose rows passed, failed or were only scored
    When a member reads it
    Then it holds how many rows gave each answer, most frequent first
    And the lowest and highest of the scores given without another answer

  @unit
  Scenario: The run's rows are read a page at a time, all or the ones that disagree
    Given a finished run of 120 rows of which 30 disagree
    When the member lists the rows that disagree
    Then the 30 rows come back in the order they were judged

  @unit
  Scenario: Costs and texts are hidden from a member who may not see them
    Given the member does not hold cost:view and may not read captured content or tool calls
    When they read the run and its rows
    Then the cost is empty on the run and on every row
    And every row's reasoning, excerpt and expected answer are empty

  @unit
  Scenario: The text of a trace older than the plan shows is hidden
    Given the member's plan hides the content of traces before a cutoff
    When they read the rows of a run on past traces
    Then a row whose trace started before the cutoff shows its verdict without any text

  @unit
  Scenario: The rows of an archived trace are hidden
    Given a run judged a trace that was archived since
    When a member reads the run and its rows
    Then that trace's row is neither listed nor counted among the answers

  # Storage

  @integration
  Scenario: A run and its rows are read back at their latest version
    Given a run stored twice and a page of rows claimed, then judged
    When they are read
    Then the run answers its latest counters and each row its verdict

  @integration
  Scenario: Archived traces are left out of a run's stored rows
    Given stored rows of a dataset row, two kept traces and an archived one
    When they are listed and their answers are counted
    Then every row but the archived trace's is there

  @unit
  Scenario: A run and its rows follow the project's retention
    When a run and a page's rows are stored
    Then the run and its dataset rows carry the days the project keeps its traces
    And a trace's row carries the days left until its trace goes, one at least

  @unit
  Scenario: Erasing a trace erases its backtest rows
    Given a backtest row judged on a trace
    When the trace is erased
    Then the row is erased too

  @unit
  Scenario: A trace erased while its page is judged leaves no row
    Given a page judging two traces
    When one of them is erased before its verdict is kept
    Then only the other trace's row is stored
    And a row whose clean-up fails after it was written is not listed

  @unit
  Scenario: A failed look for erased traces keeps the page's paid verdicts
    Given a page whose traces were judged
    When the look for erased traces fails once before the verdicts are stored
    Then the verdicts are stored and none reads as interrupted
    And the row of a trace erased meanwhile is deleted after the write

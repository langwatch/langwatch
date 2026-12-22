Feature: Backtest an unsaved online evaluation on a dataset
  As a LangWatch user writing an online evaluation
  I want to run my unsaved draft on a labelled dataset and see how often it agrees with the labels
  So that I know how far to trust it before it runs on live traces

  `evaluations.backtestOnlineEvaluation` takes the same draft a test takes, a dataset, the column
  each of the draft's variables reads, and an optional column holding the expected answer. A
  dataset row has no trace, so the query is not read: each variable is the row's cell in its
  column. The draft runs on the dataset's first rows (20 by default, at most 50) through the same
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

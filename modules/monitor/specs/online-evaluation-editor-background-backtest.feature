Feature: A long backtest runs in the background from the editor
  Backtest judges up to 100 rows while the member waits. A longer one, up to 200 past traces or
  1,000 dataset rows, asks first with its cost, then runs in the background: its progress shows in
  the pane, it can be stopped, and it is found again after a reload. The run itself is specified in
  modules/evaluation/specs/online-evaluation-backtest-run.feature (ADR-284).

  Background:
    Given a member who may manage evaluations, with the editor's Backtest tab open

  @unit
  Scenario: Only a backtest above 100 rows runs in the background
    Then a run on 100 rows, or on 500 rows of a dataset that holds 60, stays in the pane
    And a run on 101 rows or more runs in the background
    And a run in the pane judges 100 rows at most, even when the dataset grew since it was counted

  @integration
  Scenario: A long backtest asks first and shows its cost
    Given a dataset of 5,000 rows and a judge that costs 0.002 USD a call
    When the member asks for 500 rows and runs the backtest
    Then a dialog says it costs about $1.00 and that the page can be left
    And cancelling it starts nothing
    When the member confirms
    Then a background backtest starts with the unsaved draft, the columns and 500 rows

  @unit
  Scenario: A long backtest of a judge without a price says its cost is not known
    Then the dialog says the cost of the judge is not known

  @integration
  Scenario: A long backtest on past traces sends its range and the saved evaluation
    Given the member edits a saved online evaluation
    When the member picks 200 traces and confirms the run
    Then a background backtest starts on up to 200 traces of the picked range
    And it names the saved evaluation, so each verdict is compared with its stored one

  @integration
  Scenario: A background backtest shows its progress while it runs
    Given a background backtest that judged 120 of 300 rows, 80 of 100 matching label
    Then the pane shows 120 of 300 judged, the agreement, the cost so far and the verdicts
    And it reads the run again every few seconds until it ends
    And Run backtest on another long run waits for this one

  @integration
  Scenario: A background backtest is found again after a reload
    Given a background backtest on a dataset still runs for the evaluation
    When the member opens the editor again and goes to Backtest
    Then the dataset source is open with the run's progress
    And a finished run of another new evaluation is not shown

  @integration
  Scenario: A background backtest replaces the verdicts of an earlier short run
    Given the member ran a backtest on 20 rows and then a background one on 500
    When the background one has finished and the member picks 20 rows again
    Then the background run is shown, and not the verdicts of the earlier run

  @integration
  Scenario: A member stops a background backtest
    When the member presses Stop
    Then the run is asked to stop
    And once it has stopped the pane says how many rows were judged and offers no Stop

  @integration
  Scenario: A background backtest can show only the verdicts that disagree
    Given a finished background backtest of 120 rows where 60 disagree
    When the member picks Disagrees
    Then the disagreeing rows are read, 50 at a time, and the next page holds the rest

  @integration
  Scenario: A background backtest that ended early says why
    Then a run that found its budget spent names the budget and keeps its verdicts
    And a run that stopped making progress says to run it again
    And a refused start says why and starts nothing

  @integration
  Scenario: A background backtest shows no cost to a member who may not see costs
    Given the member does not hold cost:view
    Then the pane shows the run's progress without its cost

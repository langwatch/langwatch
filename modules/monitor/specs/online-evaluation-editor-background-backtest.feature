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
    And a run in the pane judges the rows it showed a cost for, even when the dataset grew since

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
    And a free judge is said to cost nothing, and a price still being read to be counted

  @integration
  Scenario: A long backtest on a dataset waits for its row count
    Given a dataset whose rows are still being counted
    Then a backtest of 500 rows cannot be run yet
    And once the count failed, the dialog asks about up to 500 rows

  @integration
  Scenario: Starting a background backtest keeps its source open
    Given the pane opened on the dataset of an earlier background backtest
    When the member starts another one on it
    Then the dataset source stays open while the new run cannot be read yet

  @integration
  Scenario: A refused background backtest keeps the verdicts of the short run
    Given the member ran a backtest on 20 rows and then a background one that was refused
    When they pick 20 rows again
    Then the verdicts of the short run are still there, and the refusal is not
    And the refusal is forgotten once another short run has started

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
    And a finished run is shown too, also on an evaluation not saved yet

  @integration
  Scenario: A background backtest of another draft says so
    Given a member ran a background backtest on a new evaluation and left it unsaved
    When they open another new evaluation with the same query and another prompt
    Then the run found is headed as a backtest of another draft, with when it started
    And a run on the draft in the editor is headed with only when it started

  @unit
  Scenario: A background backtest of a judge saved since is not another draft's
    Given a member ran a background backtest on a new evaluation with any kind of judge
    When they save the evaluation and open it again
    Then the run is headed with only when it started

  @integration
  Scenario: A background backtest stays on screen when it ends
    Given a background backtest that ends while the pane is open
    Then its result stays, also beside a short run made meanwhile
    And it makes room once a short run starts after it ended, with the same source still open

  @integration
  Scenario: A background backtest on past traces compares with the current version
    Given a finished background backtest on two traces of a saved evaluation
    When one verdict differs from the stored one
    Then the pane says 1 of 2 agree with the current version
    And the changed row shows the stored verdict struck through

  @integration
  Scenario: A background backtest counts how its verdicts fell
    Then the pane shows how many verdicts passed, failed or errored, or the spread of the scores
    And it says when no verdict could be compared with the picked column
    And it says when some calls ran out of time

  @integration
  Scenario: A background backtest that cannot be read says so
    Then a run or its verdicts that cannot be read show an error with Retry
    And a failed read is asked again more slowly, and not at all once the run is over
    And a run still not there a minute after its start is no longer said to be starting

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
    And a stop that failed is said on that run and on no other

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

Feature: A single run shows its metrics above the results table
  A run with one target, shown on its own, draws its metrics above the table: one card with every
  evaluator side by side, then cost and latency. Each metric is a strip of dots, one per row, with
  a faint grey average line behind the dots and the average written below the strip. A run with
  several targets, or a comparison of runs, keeps its bar charts instead. The Charts button shows and hides the strip.
  Each dot is a row: hovering it shows that row's summary, and clicking it takes the reader to the
  row in the table below.

  @unit
  Scenario: Each evaluator's scores, the row costs and the row durations become distributions
    Given a run with one target whose rows an evaluator scored 0.2, 0.6 and 1, at known costs and durations
    When its single-run metrics are built
    Then the evaluator's dots are 0.2, 0.6 and 1 with an average of 0.6 on an axis from 0 to 1
    And the cost dots count the target's call and its evaluators' costs per row
    And the latency dots are the row durations, on an axis from 0 to the slowest row

  @unit
  Scenario: An evaluator without scores plots passes as 1 and fails as 0
    Given an evaluator that passed two rows and failed one, with no score
    When its single-run metrics are built
    Then its dots are 1, 1 and 0 and its average reads as a pass rate

  @unit
  Scenario: Errored and skipped results, and comparison verdicts, are left out
    Given an evaluator that errored on one row and was skipped on another, and a comparison evaluator
    When the single-run metrics are built
    Then the errored and skipped rows add no dot, and the comparison evaluator has no strip

  @unit
  Scenario: Scores outside 0 to 1 get an axis from their lowest to their highest
    Given an evaluator that scored -2.5, 1 and 6.9
    When its single-run metrics are built
    Then its axis runs from -2.5 to 6.9

  @unit
  Scenario: Cost stops at its first significant digit below a dollar
    Given row costs averaging 0.002322, 0.00031, 0.0372 and 1.5 dollars
    When the cost is written on the strip or its axis
    Then it reads "$0.002", "$0.0003", "$0.04" and "$1.50"
    And a cost that rounds up to a dollar reads "$1.00", from $1 up costs keep cents ("$10.00")
    And a cost of zero reads "$0"

  @unit
  Scenario: Each row carries a short summary of its input and output for its dots
    Given a run with one target whose rows have a dataset input and a target output
    When its single-run metrics are built
    Then each row's summary holds its input column and its formatted output

  @integration
  Scenario: Hovering a dot shows the row's summary with the metric's value
    Given a run's metrics strip with an evaluator that scored the second row 0.6
    When the reader hovers that row's dot
    Then a tooltip shows the row number, the row's input and output, and "0.6" for that evaluator

  @integration
  Scenario: Clicking a dot takes the reader to the row in the table and highlights it
    Given a run's results page with one target and two rows
    When the reader clicks the second row's dot
    Then the table scrolls to the second row and highlights it for a moment

  @integration
  Scenario: The dots can be reached and opened with the keyboard
    Given a run's results page with one target
    When the reader tabs to a row's dot and presses Enter
    Then the table scrolls to that row and highlights it, as a click does

  @integration
  Scenario: A dot whose row the filters hide clears the filters first
    Given a results table whose filters hide the second row
    When the reader clicks the second row's dot
    Then the filters are cleared and the table scrolls to the second row and highlights it

  @integration
  Scenario: A clicked dot takes the reader to its row once
    Given the reader clicked a dot and the table went to its row
    When the table is drawn again, such as after leaving a comparison of runs
    Then it does not scroll to that row again

  @integration
  Scenario: A single run with one target shows every evaluator, cost and latency above the table
    Given a run's results page with one target, two evaluators and costs and durations on each row
    When the page opens
    Then one card shows both evaluators side by side, each with a dot per row and its average written below
    And a cost card and a latency card each show a dot per row and the average
    And each strip draws its average as a faint line behind the dots
    When the reader hides the charts
    Then the metrics strip is gone

  @integration
  Scenario: The results page shows the strip for one target and hides it with the Charts button
    Given a run's results page whose run has one target
    When the page opens
    Then the metrics strip shows above the table and the bar charts do not
    When the reader clicks the Charts button
    Then the metrics strip is gone

  @integration
  Scenario: A run with several targets keeps its bar charts and shows no strip
    Given a run's results page whose run has two targets
    When the page opens
    Then the bar charts show and the metrics strip does not

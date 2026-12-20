Feature: A single run shows its metrics above the results table
  A run with one target, shown on its own, draws its metrics above the table: one card with every
  evaluator side by side, then cost and latency. Each metric is a strip of dots, one per row, with
  the average drawn across the strip and written above it. A run with several targets, or a
  comparison of runs, keeps its bar charts instead. The Charts button shows and hides the strip.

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

  @integration
  Scenario: A single run with one target shows every evaluator, cost and latency above the table
    Given a run's results page with one target, two evaluators and costs and durations on each row
    When the page opens
    Then one card shows both evaluators side by side, each with a dot per row and its average written
    And a cost card and a latency card each show a dot per row and the average
    When the reader hides the charts
    Then the metrics strip is gone

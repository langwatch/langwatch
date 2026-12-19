Feature: A completed run's summary carries its evaluator verdicts
  As a developer gating CI on an experiment run
  I want the polled summary to count how many evaluations passed and failed
  So that the SDKs and the CLI can fail the job when quality drops, if I opt in

  # The summary schema declared evaluators, totalPassed, totalFailed and
  # passRate, but the progress fold filled only cell counts. Every client fell
  # back to failedCells, so a run whose evaluators all failed still exited 0.
  # Released SDKs exit 1 on `totalFailed ?? failedCells`, so the run-wide totals
  # stay unset: only the per-evaluator tallies are added, and new clients gate on
  # them behind an opt-in flag.

  @unit
  Scenario: A completed run tallies each evaluator's verdicts
    Given a run whose evaluator "exact_match" passed on 2 cells and failed on 1
    When the run completes
    Then the summary lists "exact_match" with 2 passed, 1 failed and a pass rate of 66.7

  @unit
  Scenario: Run-wide totals stay unset so released SDKs keep their exit codes
    Given a run whose evaluator "exact_match" failed on 1 cell
    When the run completes
    Then the summary lists "exact_match" with 1 failed
    And the summary carries no totalPassed, totalFailed or passRate

  @unit
  Scenario: An evaluator that crashes counts as errored, not passed
    Given a run whose evaluator "faithfulness" errored on 2 cells and passed on 1
    When the run completes
    Then the summary lists "faithfulness" with 1 passed, 0 failed and 2 errored

  @unit
  Scenario: An evaluator that crashes on every cell is not reported as passing
    Given a run whose evaluator "faithfulness" errored on every cell
    When the run completes
    Then the summary lists "faithfulness" with 0 passed, 0 failed and 2 errored

  @unit
  Scenario: A skipped evaluator counts as neither errored nor a verdict
    Given a run whose evaluator "faithfulness" was skipped on 1 cell
    When the verdict folds
    Then no verdict and no error is kept for that cell

  @unit
  Scenario: A score without a verdict counts towards the average only
    Given a run whose evaluator "faithfulness" returned scores 0.4 and 0.8 with no pass or fail
    When the run completes
    Then the summary lists "faithfulness" with 0 passed, 0 failed and an average score of 0.6
    And its pass rate stays 0 for released clients, so 0 passed and 0 failed mark no verdicts

  @unit
  Scenario: A comparison evaluator keeps no verdicts and is left out
    Given a run with one comparison evaluator and one scoring evaluator
    When the run completes
    Then the summary lists only the scoring evaluator

  @unit
  Scenario: A run with no evaluators reports an empty evaluator list
    Given a run with targets and no evaluators
    When the run completes
    Then the summary carries an empty evaluator list
    And a client can tell it apart from a server that reports no evaluator results

  @unit
  Scenario: A listed run says how many items each pass/fail scorer decided
    Given a run whose scorer "correct" passed 2 items and failed 1 and errored on 7
    When the run is listed
    Then the summary lists "correct" with a pass rate of 66.7 decided over 3 items

  @unit
  Scenario: A scorer with no verdicts carries no decided count
    Given a run whose scorer "similarity" returned scores only
    When the run is listed
    Then the summary lists "similarity" with an average score and no decided count

  @unit
  Scenario: The public run list never carries the decided count
    Given a listed run whose scorer carries a decided count
    When the run list is answered through its REST schema
    Then the scorer has its average score and pass rate and no decided count


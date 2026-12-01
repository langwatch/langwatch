Feature: Experiment run sizes
  How many runs a project's experiments hold and how big those runs are, as counts, bytes and
  times. ClickHouse computes the lengths; no cell content is read into the app.

  @integration
  Scenario: Run sizes count rows, targets, evaluators, metadata keys and the biggest cell
    Given an experiment with a run of 3 rows over 2 targets with 2 evaluators
    And the run's targets carry metadata keys the customer set and keys the platform set
    When the sizes of that experiment's runs are read
    Then the run counts 3 rows, 2 targets and 2 evaluators
    And only the metadata keys the customer set are counted
    And the biggest cell is the longest stored value in bytes

  @integration
  Scenario: Run sizes read a rewritten result once, at its latest value
    Given a run whose result for one cell was stored twice, the later one shorter
    When the sizes of that experiment's runs are read
    Then the row counts once and the biggest cell is the later value

  @integration
  Scenario: Run sizes read a run's latest state
    Given a run stored as finished and then stored again as started
    When the run totals of that experiment are read
    Then the run counts once and is unfinished

  @integration
  Scenario: Run sizes stay within one project
    Given another project holds runs under the same experiment id and run id
    When the sizes of that experiment's runs are read
    Then only the named project's runs and cells are counted

  @integration
  Scenario: Run sizes measure the newest runs of each experiment
    Given one experiment with three runs and another with one
    When the newest 2 runs of each experiment are read
    Then the first answers its two newest runs and the second its only run

  @integration
  Scenario: Active experiments are listed by id and type alone
    Given a project with an active experiment, an archived one and one of another project
    When the project's experiment kinds are read
    Then only the active experiment's id and type are answered

  @unit
  Scenario: Sizes of an experiment are folded from its measured runs
    Given runs of 10, 20 and 400 rows
    When the sizes are folded
    Then the highest is 400 rows and the p95 is the nearest-rank run
    And targets, evaluators, metadata keys and the biggest cell are the highest of any run

  @unit
  Scenario: A run counts as running while it is unfinished and was written in the last five minutes
    Given an unfinished run last written four minutes ago
    When the sizes are folded
    Then the experiment is running
    And an unfinished run last written six minutes ago is not running but stays counted

  @unit
  Scenario: An experiment without runs answers zeros
    Given an experiment nobody has run
    When the sizes are read
    Then it counts zero runs and names no run time

  @unit
  Scenario: Result sizes are read a bounded number of runs at a time
    Given more measured runs than one read of result sizes holds
    When the sizes are read
    Then the runs are read in consecutive batches and none is left out

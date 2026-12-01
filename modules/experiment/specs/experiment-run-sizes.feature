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
    And the results are counted and their bytes added up, as are the stored targets' bytes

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

  @integration
  Scenario: Only the newest runs' stored targets are read
    Given an experiment whose older runs store large targets
    When the newest run's target sizes are read under a limit the older runs would pass
    Then the newest run's sizes are answered

  @integration
  Scenario: A run whose write was repeated is sized at its latest write
    Given a run stored twice with different targets
    When its target sizes are read
    Then the later targets are counted

  @integration
  Scenario: A read past its limit answers that it was capped
    Given runs holding more bytes than one read may take
    When their result sizes are read
    Then the read answers capped and no rows

  @integration
  Scenario: Run counts cover every experiment of the project, or those named
    Given two experiments with runs
    When the run counts are read without naming one, and then naming one
    Then the first answers both and the second only the one named

  @integration
  Scenario: A run without a creation time is read in a month before its last write
    Given a run created at 0 whose results were written recently
    When its result sizes are read
    Then its results are counted

  @unit
  Scenario: A run's window follows its own times
    Given a run created at 0 beside a dated one
    When their windows are worked out
    Then the undated run's window is the month before its last write, not all of history

  @unit
  Scenario: A run counts as running while it is unfinished and was written in the last five minutes
    Given an unfinished run last written four minutes ago
    When the sizes are folded
    Then the experiment is running
    And an unfinished run last written six minutes ago is not running but stays counted

  @unit
  Scenario: An experiment without runs has no run sizes
    Given an experiment nobody has run
    When the sizes are read
    Then it has no measured runs and is not capped

  @unit
  Scenario: The measured runs are shared out over the experiments named
    Given 10 experiments
    When the sizes are read
    Then the newest 20 runs of each are asked for

  @unit
  Scenario: One slow experiment is capped alone
    Given two experiments, the first of which passes a read limit
    When the sizes are read
    Then the first is capped and the second is measured

  @unit
  Scenario: An experiment past a read limit has its newest run measured alone
    Given an experiment whose runs pass a read limit together
    When the sizes are read
    Then its newest run is measured and the experiment is capped

  @unit
  Scenario: No read starts past the call's deadline
    Given a deadline that passes while the first experiment is measured
    When the sizes are read
    Then the other experiments are capped without a read
    And each read's time limit ends by the deadline
    And with less than a second left, nothing is read and counts are refused as overloaded

  @unit
  Scenario: A run written again while it is measured is capped, not read as empty
    Given a run whose picked write is gone by the time its targets are read
    When the sizes are read
    Then the experiment is capped and that run is not answered as zero bytes

  @unit
  Scenario: Run counts past their limit are refused as overloaded
    Given run counts that pass their read limit
    When the totals are read
    Then they are refused with "clickhouse_overloaded"

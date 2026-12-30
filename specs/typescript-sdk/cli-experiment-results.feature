Feature: CLI evaluation results command
  As an engineer or coding agent debugging an evaluation
  I want to fetch per-row results for an experiment from the CLI
  So that I can inspect evaluator scores and missed rows without leaving my terminal

  Background:
    Given I have a valid API key configured
    And the LangWatch API is reachable

  @unit
  Scenario: User views the latest run of an experiment as a table
    Given an experiment whose latest run has several rows
    When I run `langwatch experiment results <experiment>`
    Then the CLI shows results from the most recent run of the experiment
    And the CLI prints a table with one row per dataset entry
    And each row shows the row index and the key evaluator scores
    And the table is truncated to the default row limit
    And the CLI exits with status 0

  @unit
  Scenario: User pins a specific run by id
    Given an experiment with more than one run
    When I run `langwatch experiment results <experiment> --run-id <runId>`
    Then the CLI shows results from the run identified by the provided run id
    And the CLI exits with status 0

  @unit
  Scenario: A row whose only failure is the comparison is still a failed row
    Given every target on a row produced output and passed its own evaluations
    But the comparison judging that row errored
    When I run `langwatch experiment results <experiment> --filter failed`
    Then that row is shown
    And the comparison's failure is shown with it

  @unit
  Scenario: User filters the table to only failed rows
    Given an experiment whose latest run has both passing and failing rows
    When I run `langwatch experiment results <experiment> --filter failed`
    Then the CLI prints only rows that errored or failed an evaluation
    And the CLI exits with status 0

  @unit
  Scenario: User narrows the table to a specific evaluator
    Given an experiment whose latest run has multiple evaluators
    When I run `langwatch experiment results <experiment> --evaluator quality`
    Then the table only displays the "quality" evaluator's column
    And the CLI exits with status 0

  @unit
  Scenario: User pipes the full payload as JSON
    When I run `langwatch experiment results <experiment> --format json`
    Then the CLI writes the full results payload as JSON to stdout
    And the JSON output is valid and parseable
    And the CLI exits with status 0

  # A Comparison evaluator judges the whole field of targets in one verdict, so
  # its results are recorded against the comparison itself rather than against
  # any one target. The command builds its output by walking the dataset — one
  # entry per (row, target) — so anything not tied to a target had no row to
  # attach to and never reached stdout. The run summary still reported the
  # comparison, which made the omission read as "the judge produced nothing"
  # rather than "the CLI dropped it".

  @unit
  Scenario: A comparison verdict reaches the CLI even though it belongs to no single target
    Given an experiment whose latest run includes a Comparison evaluator over several targets
    When I run `langwatch experiment results <experiment>`
    Then the output includes the comparison's verdict for each judged row
    And each verdict names the winning target and the judge's reasoning
    And the CLI exits with status 0

  @unit
  Scenario: Comparison verdicts follow the rows that survive filtering
    Given an experiment whose latest run includes a Comparison evaluator
    When I run `langwatch experiment results <experiment> --filter failed`
    Then the output includes comparison verdicts only for the rows that failed
    And no verdict is reported for a row that was filtered out

  # A caller that asks for JSON is usually an agent, and it does arithmetic on
  # what it receives. While the row limit cut the payload as well as the table,
  # such a caller got the first 20 rows with nothing in them saying rows were
  # missing, and any rate it worked out was quietly wrong. One report of "70%"
  # was 14 of 20 rows of a run whose real figure was 30 of 40, and the reader
  # was told an optimization had failed when it had in fact won.

  @unit
  Scenario: The row limit shortens the table and never the answer
    Given an experiment whose latest run has more rows than the row limit
    When I run `langwatch experiment results <experiment> --limit 5`
    Then the table shows five rows
    And the answer still carries every row of the run
    And the answer says how many rows matched and how many it returned

  @unit
  Scenario: Narrowing to one evaluator excludes the comparison
    Given an experiment whose latest run includes both a Comparison evaluator and a scoring evaluator
    When I run `langwatch experiment results <experiment> --evaluator quality`
    Then no comparison verdict is reported
    # The filter names one evaluator; honouring it matters more than
    # surfacing the comparison.

  # An agent that sets some failing rows aside picks them by index before it
  # reads any output, then reads only the rest. Positions in the answer shift
  # with --filter and --evaluator, so rows are named by their index.

  @unit
  Scenario: User drops chosen rows by index
    Given an experiment whose latest run has several failing rows
    When I run `langwatch experiment results <experiment> --filter failed --exclude-index 3,7`
    Then the answer carries no dataset entry and no evaluation for rows 3 and 7
    And the other failing rows keep their evaluations with score, verdict and details
    And rows are matched by their index whatever --evaluator narrows
    And on a run that repeated every row, every repetition of rows 3 and 7 is dropped
    And every dataset entry and evaluation carries the dataset row those flags take as `datasetRow`
    And every evaluation of a stored row carries that row's `traceId`, beside its verdict and details

  @unit
  Scenario: User keeps only chosen rows by index
    Given an experiment whose latest run has several rows
    When I run `langwatch experiment results <experiment> --index 0,2`
    Then the answer carries only rows 0 and 2 with their evaluations
    And the table says no rows matched when none of the indices exist
    And `meta.missingIndex` lists every named row that some target or repetition holds no entry for, with a warning on stderr

  # A target whose every call threw is recorded on the run and stores no entry.
  # An empty `meta.missingIndex` reads as a full check of the named rows, so a
  # target like that has to show up there.

  @unit
  Scenario: A target that stored no entry leaves every named row missing
    Given an experiment whose latest run recorded the target "candidate" and stored no entry for it
    When I run `langwatch experiment results <experiment> --index 0`
    Then `meta.missingIndex` lists row 0, with a warning on stderr
    And it lists row 0 as well when `--target candidate` narrows the read
    And it lists every named row when the run stored no entries at all

  @unit
  Scenario: Recorded targets that never store entries are not gaps
    Given an experiment whose latest run stored an entry for each named row
    When I run `langwatch experiment results <experiment> --index 0,1`
    Then a recorded comparison column that stored its verdicts, and no entry, leaves `meta.missingIndex` empty
    And so does a target that only scores name, on a run whose rows were stored without a target
    And a row that failed before it reached its target is the only one listed

  @unit
  Scenario: User keeps only one target of a run that compares several
    Given an experiment whose latest run compares targets "baseline" and "candidate"
    When I run `langwatch experiment results <experiment> --filter failed --target candidate`
    Then the answer carries only the dataset entries and evaluations of "candidate"
    And a row counts as failed only by the verdicts on "candidate"
    And an empty --target is refused before the run is read

  @unit
  Scenario: A failed comparison does not fail a row of the target --target names
    Given an experiment whose latest run compares targets "baseline" and "candidate"
    And only the comparison judging row 0 errored
    When I run `langwatch experiment results <experiment> --filter failed --target candidate`
    Then no row is shown
    And the comparison verdict is left out of the answer

  @unit
  Scenario: A target the run does not hold is refused
    Given an experiment whose stored run holds targets "baseline" and "candidate"
    When I run `langwatch experiment results <experiment> --filter failed --target typo`
    Then the command fails with a validation error naming "baseline" and "candidate"
    But a partial read whose target has no rows stored yet answers with no rows
    And a target the run recorded with no dataset entry answers with no rows

  @unit
  Scenario: Row indices that are not non-negative integers are refused
    When I run `langwatch experiment results <experiment> --exclude-index 1,x`
    Then the CLI says the flag takes comma-separated non-negative integers
    And the CLI exits with status 1 without reading the run

  @unit
  Scenario: User views a run that is still running
    Given an experiment whose latest run has not finished yet but has logged some rows
    When I run `langwatch experiment results <experiment>`
    Then the CLI prints the rows logged so far
    And the CLI notes that the run is still in progress and the results are partial
    And the CLI exits with status 0

  @unit
  Scenario: User requests an experiment with no runs
    Given an experiment that has never been run
    When I run `langwatch experiment results <experiment>`
    Then the CLI prints a clear message that no runs were found
    And the CLI exits with status 1

  # Results are stored after the run reports them, so a read taken while the
  # platform is still storing a large run holds part of it. One such read
  # returned 1,062 of 17,640 verdicts as plain JSON with exit status 0, and a
  # release gate compared pass rates over that sixteenth of the run.

  @unit
  Scenario: A JSON answer that is not whole says so
    Given a run whose results are still being stored
    When I run `langwatch experiment results <experiment> --format json`
    Then the answer carries how many rows and verdicts were received and how many the run reported
    And the answer is marked as not complete
    And the CLI warns on stderr that the results are partial
    And the CLI exits with status 0

  @unit
  Scenario: Requiring complete results fails on a partial answer
    Given a run whose results are still being stored
    When I run `langwatch experiment results <experiment> --require-complete`
    Then the CLI exits with status 2
    And the error says how many verdicts are still missing

  @unit
  Scenario: Waiting returns the whole run once it is stored
    Given a run whose results finish being stored a moment later
    When I run `langwatch experiment results <experiment> --wait 60`
    Then the CLI reads the run again until it is complete
    And the answer carries every row and verdict
    And the CLI exits with status 0

  @unit
  Scenario: Waiting gives up when the run stays partial
    Given a run whose results never finish being stored
    When I run `langwatch experiment results <experiment> --wait 1`
    Then the CLI exits with status 2

  @unit
  Scenario: Waiting holds on while the run is not stored yet
    Given a run reported a moment ago that the platform does not hold yet
    When I run `langwatch experiment results <experiment> --run-id <id> --wait 60`
    Then the CLI reads again instead of failing on the missing run
    And it answers once the run is stored whole

  @unit
  Scenario: Waiting reports a run that never appears
    Given a run id the platform never holds
    When I run `langwatch experiment results <experiment> --run-id <id> --wait 1`
    Then the CLI fails saying the run was not found

  @unit
  Scenario: A whole answer raises no warning
    Given a finished run whose reported rows and verdicts are all stored
    When I run `langwatch experiment results <experiment> --require-complete`
    Then the CLI prints no partial results warning
    And the CLI exits with status 0

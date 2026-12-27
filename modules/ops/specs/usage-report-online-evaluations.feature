Feature: The online evaluation counts the usage report carries
  Every install's daily report says how many online evaluations its judges ran
  over the last seven days, how many failed and how many were skipped, in all and per engine,
  so a customer whose judges are failing is seen before they write to us.
  Counts under our own engine names only: never an evaluation's name, a project,
  a model, an error text or anything that was judged.

  A run is one evaluation the judge was asked for: it answered, or it failed.
  A skipped run is counted apart, because a judge with no model to call can show as
  skipped. A run still waiting is not counted.

  @unit
  Scenario: The report counts online evaluation runs and failures over seven days
    Given an install whose online evaluations ran three times this week, one of them failing
    And one more was skipped this week
    And one run from twenty days ago
    When the report is taken
    Then it carries three runs, one failure and one skip over seven days
    And it carries them per engine, each with its runs, its failures and its skips

  @unit
  Scenario: The online evaluation counts are part of the optional category
    Given an install whose online evaluations ran this week
    And the customer switched the optional category off
    When the report is taken
    Then it carries none of the online evaluation counts

  @unit
  Scenario: A failed online evaluation count leaves only its own figures out
    Given an install whose count of online evaluations fails or takes too long
    When the report is taken
    Then it is still taken with every other figure
    And it carries none of the online evaluation counts
    And the log names the kind of error, never its text

  @unit
  Scenario: A report with or without the online evaluation counts is accepted
    Given a report from an install older than the counts
    And a report that carries them, one of its engines unknown to this receiver
    When the receiver reads each against the report schema
    Then both are accepted and the counts are kept where they were sent

  @unit
  Scenario: Text in the online evaluation counts never leaves the receiver
    Given a report whose engine entry carries an error text beside its counts
    When the receiver reads it against the report schema
    Then the counts are kept and the text is dropped

  @unit
  Scenario: A run that recorded no engine counts under the one its evaluator type runs on
    Given runs of an LLM judge, a code evaluator and a workflow that recorded no engine
    When online evaluation runs are counted for the usage report
    Then the first counts as an LLM judge and the second as code
    And the workflow counts under "other", because what it runs is the customer's own

  @unit
  Scenario: Each project is read once, with the online evaluations it still has
    Given two projects, only one of them with an online evaluation today
    When online evaluation runs are counted for the usage report
    Then each project's runs are read once
    And the read names the online evaluations that project still has

  @integration
  Scenario: Runs of an online evaluation deleted this week are still counted
    Given a failed online run and a run without an origin, both of an evaluation deleted since
    When online evaluation runs of the last seven days are counted
    Then the online run is counted as failed
    And the run without an origin is not, because it cannot be told from a result an SDK reported

  @unit
  Scenario: The counts held in memory leave out a deleted evaluation's run without an origin
    Given an online run and a run without an origin, both of an evaluation deleted since
    When online runs are read without a database
    Then only the online run is counted

  @integration
  Scenario: A deleted evaluation's run counts once its origin is known
    Given a run of an evaluation deleted since, whose first row has no origin and whose last has one
    When online evaluation runs of the last seven days are counted
    Then the run is counted once, at its last result

  @integration
  Scenario: Online runs are counted while the store lacks the columns that name them
    Given a store whose list of columns cannot be read and which lacks the engine and the origin
    When online evaluation runs of the last seven days are counted
    Then they are counted under the online evaluations that still exist

  @integration
  Scenario: Only the last result of an online run is counted
    Given a run that failed and then passed on its retry, a run that failed, a skipped run and a waiting run
    And a guardrail call, an evaluate call and an audit run of the same evaluation
    And a run from eight days ago, a run of another project and a result an SDK reported
    When online evaluation runs of the last seven days are counted
    Then two runs, one failure and one skip are counted

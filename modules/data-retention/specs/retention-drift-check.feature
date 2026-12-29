Feature: A daily check flags stored rows on a period other than the setting

  Every stored row carries its own retention, stamped when it was written. A
  changed period that was never applied leaves old rows on the old stamp, and
  ClickHouse deletes them on that stamp. Once a day the worker counts the stamps
  of every row each project stores, in every table on the retention table list,
  and compares them with the period the project resolves to now. The checks are spread
  over the day, so they run one after another. A read of many projects that stops at its
  limit is asked again for fewer projects, then for one partition at a time, and a check
  reads for at most four minutes. Projects still unread in a table are counted on the
  langwatch_data_retention_drift_unread_projects_total metric and logged as an error, so
  an unchecked table never looks clean. It reads the
  stamp and the time of a row, never what the row holds. Rows newer than a day
  are left out, so a save made while the check runs is not mistaken for drift. A project
  whose rows differ is recorded as a retention_drift_detected fact, counted on
  the langwatch_data_retention_drift_projects_total metric and logged, so the
  team sees the gap before a customer does. A drift where the rows are kept
  longer than the setting, under a shorter save of that category that no exact
  apply has reached yet, is one an admin chose to leave ("Not now"): it is recorded as deferred,
  counted with kind deferred and logged as a warning. So is a drift where the rows
  are kept shorter while an operator holds the rewrites that would raise them
  (retention-rewrite-hold.feature). Every other drift is unexpected: counted with kind unexpected and logged as an error.

  Background:
    Given an organization with a retention rule and two projects

  @unit
  Scenario: The daily wake asks for one check per organization with rules
    When the drift check wakes
    Then one check command is sent per organization holding a retention rule
    And a repeated wake for the same instant asks for the same sweep once

  @unit
  Scenario: The day's checks are spread, so they run one after another
    Given several organizations hold a retention rule
    When the drift check sweeps
    Then each check is due five minutes after the one before
    And more checks than fit in twenty hours are spread evenly over them

  @unit
  Scenario: An organization whose check cannot be sent is counted, not fatal
    Given sending the check for one organization fails
    When the drift check sweeps
    Then the other organizations are still asked
    And the failure is counted and logged

  @unit
  Scenario: The daily sweep prunes the check's sent outbox rows
    When the drift check wakes
    Then the check's dispatched outbox rows older than a week are deleted

  @unit
  Scenario: A failed outbox prune does not fail the drift sweep
    Given deleting the dispatched outbox rows fails
    When the drift check wakes
    Then the sweep still resolves

  @integration
  Scenario: Stored rows on another period are flagged
    Given a project resolves to 91 days for traces
    And stored traces are stamped for 30 days
    When the drift check runs for the organization
    Then a retention_drift_detected fact names the project, traces, 91 days expected and 30 days found, as unexpected
    And the drift metric and an error log name the project

  @integration
  Scenario: Stored rows on the current period are not flagged
    Given every stored trace is stamped for the period the project resolves to
    When the drift check runs for the organization
    Then no drift is recorded

  @integration
  Scenario: Every stored age is read
    Given a project's only trace on another period is 250 days old
    When the drift check runs for the organization
    Then that project is flagged

  @integration
  Scenario: Every table of a category is read
    Given a project's trace summaries are on the current period
    And its stored spans are stamped for fewer days
    When the drift check runs for the organization
    Then the project is flagged for traces
    And the log names the table and its row count

  # An id index row is never lowered, so it rightly stays longer after a shorter apply.
  @unit
  Scenario: Id indexes are left out of the drift check
    Given an id index holds a project's rows on another period
    When the drift check runs for the organization
    Then no drift is recorded for them

  @integration
  Scenario: Rows newer than a day are left out
    Given a project's only trace on another period was stored an hour ago
    When the drift check runs for the organization
    Then no drift is recorded for that project

  @unit
  Scenario: A check leaves out the last day before it runs, however late that is
    Given an organization's check runs nineteen hours after the daily wake
    When it reads the stored rows
    Then the day it leaves out ends when the check runs, not at the wake

  @integration
  Scenario: Events that are never deleted are not compared with a period
    Given the event log holds events of a kind that is kept forever
    When the drift check runs for the organization
    Then no drift is recorded for them

  @unit
  Scenario: Rows kept longer after a shorter save that was not applied are deferred
    Given the organization saved a shorter period for traces and did not apply it
    And a project's traces are stamped for the longer period it had before
    When the drift check runs for the organization
    Then the drift is recorded as deferred
    And the metric counts it with kind deferred
    And it is logged as a warning, not an error

  @unit
  Scenario: Drift in a category that was not shortened stays unexpected
    Given the organization saved a shorter period for traces only and did not apply it
    And a project's experiment runs are stamped for more days than it resolves to
    When the drift check runs for the organization
    Then the traces drift is recorded as deferred
    And the experiment runs drift is recorded as unexpected

  @unit
  Scenario: Rows kept shorter than the setting are unexpected even under a deferred save
    Given the organization saved a shorter period for traces and did not apply it
    And a project's traces are stamped for fewer days than it resolves to
    When the drift check runs for the organization
    Then the drift is recorded as unexpected and logged as an error

  @unit
  Scenario: Rows kept shorter while rewrites are held are deferred
    Given an operator holds the rewrites of stored data for one of two projects
    And both projects' traces are stamped for fewer days than they resolve to
    When the drift check runs for the organization
    Then the held project's drift is recorded as deferred and logged as a warning
    And the other project's drift is recorded as unexpected and logged as an error

  @unit
  Scenario: Rows kept longer after the shorter save was applied are unexpected
    Given the organization saved a shorter period for traces and applied it afterwards
    And a project's traces are still stamped for the longer period
    When the drift check runs for the organization
    Then the drift is recorded as unexpected and logged as an error

  @unit
  Scenario: A deferred save at a scope that holds the project covers it
    Given the project's team saved a shorter period for traces and did not apply it
    And the organization applied before that save
    When the drift check finds the project's traces kept longer
    Then the drift is recorded as deferred

  @unit
  Scenario: An apply status that cannot be read leaves every drift unexpected
    Given reading the organization's apply status fails
    When the drift check finds a project's traces kept longer
    Then the drift is recorded as unexpected
    And the failure is logged

  @integration
  Scenario: A deferred drift over stored rows is recorded apart from an unexpected one
    Given a project resolves to 91 days for traces under a shorter save that was not applied
    And stored traces are stamped for 371 days
    When the drift check runs for the organization
    Then the retention_drift_detected fact names that project's drift as deferred
    And the metric counts it with kind deferred

  @unit
  Scenario: A table that cannot be read is skipped and the rest are checked
    Given reading one table fails
    When the drift check runs for the organization
    Then the other tables are still checked
    And the table's projects are counted as unchecked and logged as an error

  @unit
  Scenario: A read that is too large is split until every row is checked
    Given reading one table for twelve projects at once stops at its limit
    And one of them holds too many rows for one read
    When the drift check runs for the organization
    Then the table is read for fewer projects at a time
    And the large project's rows are read one partition at a time
    And its drift is recorded over all its rows, and no project is counted as unchecked

  @unit
  Scenario: A partition that is still too large is counted as unchecked
    Given one partition of a project's rows still stops at the limit
    When the drift check runs for the organization
    Then the drift in the other partitions is recorded
    And the project is counted as unchecked and logged as an error

  @unit
  Scenario: A check that runs out of time counts what it did not reach
    Given one table does not answer in the time a check may read for
    When the drift check runs for the organization
    Then the drift in the tables it read is recorded
    And that table and the ones not reached are counted as unchecked and logged as an error

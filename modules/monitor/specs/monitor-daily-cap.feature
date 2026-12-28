Feature: A monitor that reached its daily cap reads as capped until the next UTC midnight
  Evaluation records that an online evaluation reached its daily cap, or a budget that blocks, as
  its own fact, online_evaluation_capped (modules/evaluation/specs/online-evaluation-budgets.feature).
  Monitor reacts from its own side: it stores when the monitor runs again on the monitor row as
  cappedUntil, and every monitor read returns it, so the list can say "Stopped until" that time.
  Marking a monitor capped is not an edit: it keeps the monitor's updatedAt. Changing the daily
  cap, the evaluator or its label clears the mark, since the new one decides from the next run. ADR-275.

  @unit
  Scenario: A capped fact marks the monitor capped until the next UTC midnight
    Given an online evaluation with a daily cap
    When evaluation reports it reached its daily cap on 2026-12-13
    Then the monitor reads as capped until 2026-12-14T00:00:00Z

  @unit
  Scenario: A stop by a budget marks a monitor whatever its own cap is
    Given an online evaluation, with or without a daily cap
    When evaluation reports that a monthly organization budget stopped it on 2026-12-13
    Then the monitor reads as stopped until the budget resets, on 2027-01-01T00:00:00Z

  @integration
  Scenario: Marking a monitor capped keeps its revision
    Given an online evaluation at revision R
    When it is marked capped until the next UTC midnight
    Then its updatedAt still reads R

  @unit
  Scenario: A redelivered capped fact leaves the mark as it is
    Given a monitor marked capped until 2026-12-14T00:00:00Z
    When the same capped fact is delivered again
    Then the monitor still reads as capped until 2026-12-14T00:00:00Z

  @unit
  Scenario: A capped fact about a deleted monitor is ignored
    Given the monitor was deleted after it reached its cap
    When evaluation reports it reached its daily cap
    Then nothing is written

  @unit
  Scenario: Changing the daily cap clears the capped mark
    Given a monitor marked capped until the next UTC midnight
    When its daily cap is changed
    Then the monitor no longer reads as capped

  @unit
  Scenario: Changing what judges clears the capped mark
    Given a monitor marked capped until the next UTC midnight
    When it is saved with another evaluator, or with a check that calls no model
    Then the monitor no longer reads as capped
    But a save that changes neither its cap nor its evaluator keeps the mark

  @unit
  Scenario: Choosing another evaluator version clears the capped mark
    Given a monitor that runs the evaluator's latest version, marked capped until the next UTC midnight
    When it is saved with a label, which runs that label's version
    Then the monitor no longer reads as capped
    But a save that sends the label it already has keeps the mark

  @unit
  Scenario: A capped fact about a cap the monitor no longer has is ignored
    Given an online evaluation whose daily cap was raised after it reached the old one
    When evaluation's fact about the old cap is delivered
    Then the monitor does not read as capped

  @unit
  Scenario: A resumed fact clears the capped mark
    Given a monitor marked capped until the next UTC midnight
    When evaluation reports that it runs again
    Then the monitor no longer reads as capped

  @integration
  Scenario: A resumed fact about another mark or revision clears nothing
    Given a monitor marked capped until 2026-12-15T00:00:00Z
    When a resumed fact names an older mark or an older revision
    Then the monitor still reads as capped until 2026-12-15T00:00:00Z

  @integration
  Scenario: A mark never moves an earlier capped-until over a later one
    Given a monitor marked capped until 2026-12-15T00:00:00Z
    When a fact from the day before marks it capped until 2026-12-14T00:00:00Z
    Then the monitor still reads as capped until 2026-12-15T00:00:00Z

  @unit
  Scenario: A stop that takes over a later one moves the mark to its earlier end
    Given a monitor marked capped until 2027-01-01T00:00:00Z
    When evaluation reports a stop until 2026-12-14T00:00:00Z that takes over that end
    Then the monitor reads as capped until 2026-12-14T00:00:00Z
    But a monitor marked until another later time keeps its mark

  @integration
  Scenario: Only the end a stop names as taken over moves to an earlier one
    Given a monitor marked capped until 2027-01-01T00:00:00Z
    When it is marked until 2026-12-14T00:00:00Z in place of 2027-02-01T00:00:00Z
    Then it still reads as capped until 2027-01-01T00:00:00Z
    But marked in place of 2027-01-01T00:00:00Z, it reads as capped until 2026-12-14T00:00:00Z

  @integration
  Scenario: The REST read answers when a capped monitor runs again, as the tRPC read does
    Given a project with release_online_evaluations_editor
    And a monitor marked capped until 2026-12-14T00:00:00Z
    When the monitor is read over REST
    Then it answers cappedUntil "2026-12-14T00:00:00.000Z"
    And a monitor that was never capped answers cappedUntil null

  @integration
  Scenario: Without the flag the REST read still answers cappedUntil
    Given a project without release_online_evaluations_editor
    And a monitor marked capped until 2026-12-14T00:00:00Z
    When the monitor is read over REST
    Then it answers cappedUntil "2026-12-14T00:00:00.000Z", as every monitor read does
    And the other query fields stay hidden

  @unit
  Scenario: A copied monitor is not capped
    Given a monitor marked capped until the next UTC midnight
    When it is copied to another project
    Then the copy does not read as capped

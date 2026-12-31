Feature: The TTL reconciler keeps the retention rule a table already stores
  As the platform operator whose tables carry a retention rule in either of its two forms
  I want the reconciler to leave that rule as it is stored
  So that a change to cold storage never swaps one form for the other

  # A retention rule deletes a row _retention_days after its own time. It is stored either
  # without a condition, or with "WHERE _retention_days > 0" behind it. Both are correct.
  # MODIFY TTL replaces a table's whole TTL, so a rewrite sends the rule along as stored.

  @unit @integration
  Scenario: A table in sync keeps its retention rule in either form
    Given a table TTL that already matches the deployment's cold storage settings
    And the table stores its retention rule in either form
    When TTL reconciliation runs
    Then the table TTL is not changed

  @unit
  Scenario: Changing the hot days keeps the retention rule as stored
    Given cold storage is enabled
    And a table stores its retention rule in either form
    When the operator changes the table's hot days and TTL reconciliation runs
    Then the move clause has the new hot days
    And the retention rule stays exactly as stored

  @unit
  Scenario: Turning cold storage on keeps the retention rule as stored
    Given a tiered table that has a retention rule in either form and no move clause
    When cold storage is turned on and TTL reconciliation runs
    Then the move clause is added
    And the retention rule stays exactly as stored

  @unit @integration
  Scenario: Turning cold storage off keeps the retention rule as stored
    Given a table that has a move clause and a retention rule in either form
    When cold storage is turned off and TTL reconciliation runs
    Then the move clause is gone
    And the retention rule stays exactly as stored

  @unit
  Scenario: Changing the hot days adds no retention rule to a table without one
    Given cold storage is enabled
    And a table that has a move clause and no retention rule
    And the reconciler was handed no list of managed tables
    When the operator changes the table's hot days and TTL reconciliation runs
    Then the table TTL has only the move clause

  @unit @integration
  Scenario: Reconciling a retention rule starts no work on stored rows
    Given a table that stores its retention rule in either form
    When TTL reconciliation rewrites the table TTL
    Then only the table's definition changes
    And no mutation is started

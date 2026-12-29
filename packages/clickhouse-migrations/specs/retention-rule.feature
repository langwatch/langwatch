Feature: Every ClickHouse database has the retention rule
  As the platform operator
  I want each table that stores a retention to delete its rows when that retention ends
  So that a database set up today keeps data no longer than one set up a year ago

  # The tables are named in TABLE_TTL_CONFIG. No caller hands them over, so none can forget them.

  @integration
  Scenario: A new database has the retention rule on every table that stores a retention
    Given an empty database
    When the migrations and the TTL reconciliation run on it once
    Then each table that names a retention column has the retention DELETE clause
    And a second reconciliation changes no table

  @integration
  Scenario: The upgrade writes the retention rule on a database that lacks it
    Given a migrated database whose tables have no retention rule
    When the reconciler of the upgrade runs
    Then each table that names a retention column has the retention DELETE clause
    And no mutation is started

  @unit
  Scenario: The reconciler adds the retention rule to a table that lacks it
    Given a table that carries no TTL
    When TTL reconciliation runs
    Then the table receives the retention DELETE clause

  @unit
  Scenario: The reconciler keeps the retention rule of a table it rewrites
    Given a tiered table that carries the retention rule
    When TTL reconciliation rewrites the table's cold-storage TTL
    Then the rewritten TTL still carries the retention DELETE clause

  @unit
  Scenario: The reconciler keeps an operator's own DELETE clause on a tiered table
    Given a tiered table without the retention rule and with a DELETE clause of the operator
    When TTL reconciliation runs
    Then the table has the retention DELETE clause and the operator's clause

  # ClickHouse refuses a second DELETE clause without WHERE on one table.
  @integration
  Scenario: A table with an operator's own DELETE clause without WHERE is left as it is
    Given a table without the retention rule and with a DELETE clause of the operator that has no WHERE
    And another table without the retention rule
    When TTL reconciliation runs
    Then it ends well and leaves the TTL of the first table as it was
    And the other table receives the retention DELETE clause

  @unit
  Scenario: A tiered table with an operator's own DELETE clause without WHERE is left as it is
    Given a tiered table without the retention rule and with a DELETE clause of the operator that has no WHERE
    When TTL reconciliation runs
    Then the TTL of that table is not changed

  @unit
  Scenario: Every table with a retention has the rule, and no other table
    Given the tables that the data-retention module names
    When they are compared with the tables that the reconciler writes the rule on
    Then both are the same tables

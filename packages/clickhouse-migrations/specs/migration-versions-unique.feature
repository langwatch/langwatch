Feature: ClickHouse migration versions are unique
  As a developer merging schema changes
  I want two migration files never to share a version number
  So that goose does not panic with a duplicate version at deploy time

  @unit
  Scenario: Two migration files never share a version
    Given the ClickHouse migration files
    When their leading version numbers are read
    Then no version appears on more than one file

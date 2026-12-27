Feature: The TTL reconciler drops cold-storage moves when cold storage is off
  As the platform operator who turned CLICKHOUSE_COLD_STORAGE_ENABLED off
  I want the reconciler to strip the TO VOLUME / TO DISK clause from every table TTL
  So that ClickHouse stops moving parts to object storage

  # TTL moves ignore the storage policy's move_factor, so a move clause left in
  # a table TTL keeps relocating parts whatever the flag says.

  @unit @integration
  Scenario: Turning cold storage off drops the move clause and keeps the DELETE clauses
    Given cold storage is disabled
    And a table TTL has a move clause and a retention DELETE clause
    When TTL reconciliation runs
    Then the table TTL is rewritten without the move clause
    And the DELETE clause stays exactly as stored
    And no mutation is started

  @unit @integration
  Scenario: Turning cold storage off puts the retention rule in place of a TTL that only moved parts
    Given cold storage is disabled
    And a table TTL has only a move clause
    When TTL reconciliation runs
    Then the table TTL is the retention DELETE clause alone

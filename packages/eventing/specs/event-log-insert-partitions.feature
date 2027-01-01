Feature: An event_log insert spanning many weeks never fails other writers' inserts
  As the event store every job appends through
  I want an insert of historic events to stay out of the shared async-insert flush
  So that a backfill or replay across many weeks cannot fail the live inserts it would share a
  flush with (#8876)

  event_log is partitioned by toYearWeek(EventOccurredAt), and ClickHouse refuses an insert
  block that touches more than max_partitions_per_insert_block (100) partitions. Async inserts
  of the same shape from every client are flushed as one block, so one insert spanning more
  than 100 weeks failed every live insert waiting on that flush.

  @unit
  Scenario: Events of one week join the shared async-insert flush as before
    Given an append whose events all occurred in the same week
    When the ClickHouse event store inserts it into the event log
    Then it is sent as one async insert that waits for its flush

  @unit
  Scenario: Events of several weeks are inserted on their own, outside the shared flush
    Given an append whose events occurred across several weeks
    When the ClickHouse event store inserts it into the event log
    Then it is sent synchronously, so its block never joins another writer's flush

  @unit
  Scenario: Events spanning more than 100 weeks are inserted in week-bounded blocks
    Given an append whose events occurred across 120 different weeks
    When the ClickHouse event store inserts it into the event log
    Then it is sent synchronously in blocks of at most 50 weeks each
    And every event is sent exactly once, each week's events together in one block

  @unit
  Scenario: Events are grouped by the same weeks ClickHouse partitions event_log by
    Given two events either side of midnight between a Saturday and a Sunday, in UTC
    When the event store groups them by week
    Then they fall in different weeks
    And events with no occurred time share a week of their own

  @unit
  Scenario: A folded insert split into week blocks declares only each block's own tenants
    Given appends of two tenants of one organisation folded into one insert spanning 51 weeks
    When the ClickHouse event store splits it into week blocks
    Then each block is resolved for, and declares, only the tenants whose rows it carries

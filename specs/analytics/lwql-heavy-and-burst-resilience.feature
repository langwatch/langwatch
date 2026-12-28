Feature: LangWatchQL survives heavy reads and bursts against PostgreSQL-backed tables
  A legitimate heavy analytics statement should finish rather than hit a scan
  ceiling it never came near in time, and a burst of statements over one
  PostgreSQL-backed table must not starve each other of connections.
  Reasoning and measurements: modules/analytics/adrs/008-lwql-heavy-reads-and-engine-pools.md

  # ---------------------------------------------------------------------------
  # Heavy reads. A three-step statement over `spans` (trace ids, then a span
  # name, then another) was refused with TOO_MANY_BYTES after 4 seconds, at a
  # byte ceiling the 60 second budget would not have reached for ten times as
  # long. Pushing the span-name filter into PREWHERE does not cut the bytes:
  # matching spans sit in every granule, so every granule's wide columns are read.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The scan ceiling leaves room for a heavy statement inside the time cap
    Given the shipped LangWatchQL resource limits
    When the byte ceiling is compared with what the time budget lets one query read
    Then the byte ceiling is above the 10 GB the first refusal was seen at
    And a full-speed scan to the byte ceiling finishes inside the execution time cap

  @unit
  Scenario: A statement over the scan ceiling is refused with a coded, actionable error
    Given the server refuses a statement for reading more bytes than its ceiling
    When the refusal reaches the caller
    Then the caller receives "query_scan_limit_exceeded"
    And its first tip says to leave out the captured input and output columns when the query reads them

  # ---------------------------------------------------------------------------
  # Pools. Every PostgreSQL-engine table held two connections. A statement that
  # names one table twice holds two connections for its whole run, so two such
  # statements at once each hold one, wait on the other and fail together after
  # the pool's wait (5 s, twice): code 614 after exactly 10 s, then 20 s.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A mapped table's pool covers every concurrent statement naming it twice
    Given the identity may run at most N statements at once
    When a PostgreSQL-engine table is mapped
    Then its pool holds at least two connections for each of the N statements
    And it closes a connection when a statement releases it

  @unit
  Scenario: A table built with the old pool reads as stale
    Given an engine table was built before its pool was sized from the concurrency cap
    When the drift check compares its stamp with the current one
    Then the table is rebuilt on the next converge

  @unit
  Scenario: The reader role's connection cap clears the connections a burst can hold
    Given the catalog, the replicas and the concurrency cap
    When the reader role's connection limit is derived
    Then it covers every replica running the cap's statements, each naming a table twice

  @unit
  Scenario: A lost PostgreSQL connection is a named, retryable refusal
    Given the server fails a statement with POSTGRESQL_CONNECTION_FAILURE
    When the refusal reaches the caller
    Then the caller receives "lwql_source_unavailable", a platform fault marked retryable
    And it is not reported as an unknown error

  @unit
  Scenario: A read PostgreSQL cancels at its statement timeout is a named timeout
    Given a statement reads a PostgreSQL-backed table
    When PostgreSQL cancels the read at its statement timeout, with or without a CONTEXT block
    Then the caller receives "query_timeout", as for ClickHouse's own time limit
    And it is not reported as an unknown error

  @unit
  Scenario: Only PostgreSQL's own statement timeout is read as one
    Given a run fails with another error
    When its text, its rows or the query it quotes hold the statement timeout's words
    Then the caller does not receive "query_timeout"
    And any other PostgreSQL error is reported as before

Feature: A ClickHouse statement is a span that names its server
  As an operator with more than one ClickHouse server
  I want slow and failed statements in the trace of the request that sent it, with its server
  So that I can tell which server made a request slow

  Spans leave the process, so a span never carries the statement, its parameters or its rows.

  @unit
  Scenario: A read is a span that names its target and host
    Given an organisation on a ClickHouse server of its own
    When the app reads that organisation's traces
    Then the span names the organisation as the target, and the host name of its server
    And it carries no login, statement or parameter

  @unit
  Scenario: A process sends the host name of its server, and no login
    Given a ClickHouse URL with a user and a password
    When the process that opened it reads
    Then the span that reaches the exporter names the host alone

  @integration
  Scenario: The spans of a moved organization name the server that serves it
    Given an organisation with a staged ClickHouse server
    When it is switched to that server, and later back
    Then the spans of its reads carry the host name of the server that answered each of them

  @unit
  Scenario: An insert and a command are spans too
    When the app inserts rows or sends a command
    Then the span names the table, the target and, for an insert, how many rows it carried

  @unit
  Scenario: A statement whose organisation cannot be placed is still a span
    Given a private route, and a project whose organisation cannot be looked up
    When the app reads that project's traces
    Then the read is refused as before
    And the span and the metrics name the target "unresolved"

  @unit
  Scenario: Fast statements get a span at a share
    Given a share of 0.01 for fast statements
    When 100 fast statements run
    Then about one gets a span, which states that share

  @unit
  Scenario: Slow statements get a span at a higher share
    When 100 statements take between one and ten seconds
    Then about ten get a span, which states that share
    And a share of 0.2 for fast statements gives twenty of them a span

  @unit
  Scenario: A very slow or failed statement always gets a span
    Given a share of 0 for fast statements
    When a statement takes ten seconds, or fails
    Then it gets a span, in the trace of the request that sent it
    And a failure is recorded by its class and code, never by its message

  @unit
  Scenario: The share of fast statements is a setting
    Given CLICKHOUSE_FAST_STATEMENT_TRACE_SHARE from 0 to 1
    When the process starts
    Then fast statements get a span at that share, or at 0.01 when it is not set
    And a value outside that range stops the start

  @unit
  Scenario: The statement metrics name the target
    When a read reaches the server
    Then clickhouse_query_duration_seconds and clickhouse_query_total carry the target
    And the target is "shared" or an organisation, never a node

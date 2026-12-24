Feature: A projection write waits until ClickHouse has stored the row
  As a user reading my traces and runs
  I want a row ClickHouse fails to store to be written again
  So that a trace is never missing from the list, or shown with old totals

  ClickHouse can answer an async insert before it stores the row. A server short of memory can then
  drop the row, and no error reaches the queue. An insert that waits for the flush gets that error.

  @integration
  Scenario: A trace summary the server fails to flush is a failed write
    Given a ClickHouse server that refuses to store one project's trace summaries
    When the app writes a trace summary of that project
    Then the write fails, so the queue repeats it

  @integration
  Scenario: A repeated trace summary write leaves one summary
    Given a trace summary that was written
    When the app writes the same summary again
    Then the trace has one summary, with the same span count

  @unit
  Scenario: Every single-row projection write waits for its flush
    When a suite run, a Langy analytics event or a governance spend row is written
    Then the insert waits for the flush

  @unit
  Scenario: A page of governance traces is one spend write
    When a pass writes a page of governance traces
    Then their spend rows go in one insert

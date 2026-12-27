@traces
Feature: A trace's summary is read from what its fold cached
  Every span that arrives asks for the trace's summary: the evaluation trigger, the
  automations and the evaluations that wait for another one. The fold that writes the
  summary keeps it in a cache right after it stores the row, so these reads need no
  query for the row itself. The store still answers when the cache does not hold it.

  @unit
  Scenario: A cached summary answers without a read of the store
    Given the fold stored the summary of a trace and cached it
    When a caller asks for that summary
    Then the cached state answers, and the summary table is not read

  @unit
  Scenario: The store answers a summary the cache cannot
    Given the cache holds nothing for a trace, or a trace with no span yet
    When a caller asks for its summary
    Then the store answers, as it does without a cache

  @unit
  Scenario: A deleted or archived trace's summary is never answered from the cache
    Given the cache holds the summary of a trace
    When the trace is deleted or archived
    Then the store answers, which hides it

  @integration
  Scenario: A cached summary equals the row it was stored as
    Given a summary the fold stored in ClickHouse and cached
    When it is read from the cache and from the row
    Then both hold the same values
    And only the time of the last event, which no reader of the row uses, is left out of the row

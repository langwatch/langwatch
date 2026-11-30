Feature: A trace's origin is its own trace_summaries column
  Every trace search hides Langy's turns by origin unless the query names origin. Reading the
  origin from the Attributes map loads each trace's whole map, which ran a large project's
  search out of ClickHouse memory. Goose migration 00137 adds `Origin` to trace_summaries,
  computed from the same rule as `deriveTraceOrigin`, and starts one mutation that stores it in
  the parts written before it; a background upgrade step waits on that mutation on every
  ClickHouse target. Until a part is rewritten it computes the value from its map on read.

  Rule: A search reads the origin column wherever the target has it

    @unit
    Scenario: A default search reads origin from the Origin column, not the Attributes map
      Given a regular project whose ClickHouse target has the Origin column
      When an SDK searches its traces without naming origin
      Then the count and page-id statements hide Langy's turns by the Origin column
      And neither statement reads the Attributes map

    @unit
    Scenario: A search on a target without the Origin column reads origin from the Attributes map
      Given a regular project whose ClickHouse target has not run migration 00137 yet
      When an SDK searches its traces without naming origin
      Then the statements still hide Langy's turns, reading the origin from the Attributes map

  Rule: The projection writes the origin from the same rule as every other reader

    @unit
    Scenario: The trace summary projection writes each trace's origin
      Given traces stamped "langy", stamped "application", stamped with an empty origin and unstamped
      When the trace summary projection stores them
      Then their rows carry Origin "langy", "application", "application" and "application"

    @unit
    Scenario: The Origin column computes the same value as the contract's expression
      Given goose migration 00137
      Then the Origin column's DEFAULT is the contract's trace origin expression

  Rule: A background step waits for every target to store the column

    @unit
    Scenario: The origin backfill step run twice leaves the same end state
      Given every ClickHouse target's parts already store the Origin column
      When the origin backfill step runs twice
      Then neither run starts a mutation
      And both runs report every target done

    @unit
    Scenario: The origin backfill step waits on every ClickHouse target, private ones included
      Given the shared target and a private target each still have a part without the Origin column
      When the origin backfill step runs
      Then it starts the Origin mutation once on each target that lists none
      And it finishes once both targets store the column

    @unit
    Scenario: The origin backfill step resumes from its checkpoint
      Given an earlier run saved a checkpoint after the shared target finished
      When the origin backfill step resumes
      Then it leaves the shared target alone
      And it finishes the private target

  Rule: A trace search too large for ClickHouse memory answers a typed refusal

    @unit
    Scenario: A trace search that runs out of ClickHouse memory answers 422 query_memory_exceeded
      Given ClickHouse refuses the search's statements with MEMORY_LIMIT_EXCEEDED
      When an SDK posts a trace search
      Then the answer is 422 with code "query_memory_exceeded"
      And it tells the caller to narrow the time range or lower the page size

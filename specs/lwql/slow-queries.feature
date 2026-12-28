Feature: A slow LangWatchQL query gets a minute, spills to disk, and says it is slow
  Stock widgets on a project with about 2M traces a month ran past 10 s or 1 GB. The owner raised
  the time cap to 60 s (2026-11-11), the settings profile spills a big GROUP BY, sort or join to
  disk instead of failing at the memory cap, and a widget says when its query is slow or ran out
  of time.
  A query whose database time was long, or that read a large share of a ceiling, answers with a
  SLOW_QUERY note in its diagnostics: how long the database spent on it, what it read, the likely heavy part of the
  statement and the changes that make it cheaper. The note is made where every run is answered, so the editor,
  Langy, the REST API and the CLI read the same words.

  @unit
  Scenario: A LangWatchQL query may run for up to 60 seconds
    Given the shipped LangWatchQL limits
    Then the settings profile pins max_execution_time at 60 seconds
    And the client waits 5 seconds longer than that before it gives up

  @unit
  Scenario: The LangWatchQL profile spills a big GROUP BY, sort or join to disk
    Given the LangWatchQL settings profile
    Then it pins the GROUP BY and sort spill thresholds at half the memory cap
    And it pins a grace hash join with its in-memory budget

  @integration
  Scenario: A widget whose query runs past 5 seconds says it is a slow query
    Given a widget whose query has not answered for 5 seconds
    Then its loading skeleton says "Slow query, still running…"

  @unit
  Scenario: A widget whose query runs out of time says it took longer than LangWatch allows
    Given a widget whose query fails with "query_timeout"
    Then the card says "Nothing is broken. This widget took longer than LangWatch allows."
    And it adds "Pick a shorter time range or add a filter." on a widget its reader can edit, and "Pick a shorter time range." on a built-in widget or for a reader who cannot edit

  @integration
  Scenario: A query that ran past 5 seconds answers with a SLOW_QUERY note on every surface
    Given a statement over spans that reads the captured input
    When it runs through POST /api/v1/query and takes 12.4 seconds
    Then the answer's diagnostics hold a "SLOW_QUERY" note
    And the note says "Slow query: the database spent 12.4 s on it and read 4.2 GB"
    And it names spans.CapturedInput as the heavy part

  @integration
  Scenario: Time spent judging eval columns does not make a query slow
    Given a statement ClickHouse answers well under 5 seconds, after which hydration and judging take 8 seconds
    When it runs over real ClickHouse through POST /api/v1/query with the shipped thresholds
    Then the answer's diagnostics hold no "SLOW_QUERY" note
    And the answer's elapsed time still counts the judging

  @integration
  Scenario: The SLOW_QUERY note carries the statistics ClickHouse reported for the run
    Given the slow-query thresholds lowered so any run qualifies
    When a statement runs over real ClickHouse through POST /api/v1/query
    Then the note's rows and bytes read are the ones the answer's statistics carry
    And the note says how long the database spent on it, in the elapsed time its meta carries

  @unit
  Scenario: The SLOW_QUERY note says how long the query took, what it read and where LangWatch stops a query
    Given a run that took 12.4 seconds and read 4.2 GB in 310,000,000 rows
    Then the note says "Slow query: the database spent 12.4 s on it and read 4.2 GB in 310,000,000 rows."
    And it says LangWatch stops a query at 60 s, 30.0 GB or 1,000,000,000 rows read
    And its meta carries the elapsed time, bytes and rows read

  @unit
  Scenario: The SLOW_QUERY note names captured content as the heavy part and says to leave it out
    Given a slow run whose statement filters on spans.CapturedInput
    Then the note names spans.CapturedInput as the heavy part
    And its first fix says to leave spans.CapturedInput out until other filters have narrowed the rows

  @unit
  Scenario: A slow read bounded only through a function asks for a range, as UNBOUNDED_TIME_RANGE does
    Given a slow run over traces whose only condition on OccurredAt is "toDate(OccurredAt) >= ..."
    Then the answer's diagnostics hold an UNBOUNDED_TIME_RANGE note for traces
    And the SLOW_QUERY note says it reads traces with no time range its scan can use
    And a fix says "Add a range on traces.OccurredAt"

  @unit
  Scenario: A slow read of a view no filter makes cheaper is not told to add a time range
    Given a slow run over prompt_versions, whose rows PostgreSQL holds, that reads ConfigData
    Then the answer's diagnostics hold no UNBOUNDED_TIME_RANGE note
    And the SLOW_QUERY note says to read fewer columns and leave out ConfigData
    And no fix asks for a time range or a filter

  @unit
  Scenario: A slow read of both kinds of view keeps the ClickHouse steps first
    Given a slow run that joins traces with prompts, whose rows PostgreSQL holds
    Then a fix asks for a shorter time range, or for a range on traces.OccurredAt when it has none
    And a fix asks for a filter
    And the step for prompts, to choose only the columns needed, comes last

  @unit
  Scenario: A slow read of spans that touches no attribute map is pointed at span_metrics
    Given a slow run over spans that reads no attribute map or captured text
    Then a fix says "Read span_metrics instead of spans once you have checked it covers the period you ask for"

  @unit
  Scenario: A slow read of a column the narrower view lacks is not pointed at that view
    Given a slow run over spans that reads spans.ServiceName, which span_metrics does not have
    Then no fix points at span_metrics

  @unit
  Scenario: A slow read of every column of a view is not pointed at its narrower twin
    Given a slow run that reads spans through "*", "s.*" or "COLUMNS('…')"
    Then no fix points at span_metrics
    And the note names the attribute maps the star reads as the heavy part
    And a bare count(*) still counts as reading no column

  @unit
  Scenario: A quick query that read over a third of a ceiling still gets the SLOW_QUERY note
    Given a run that finished in under a second but read half the byte ceiling
    Then the answer's diagnostics hold a "SLOW_QUERY" note

  @unit
  Scenario: A quick, light query gets no SLOW_QUERY note
    Given a run that finished in 300 ms and read 4 MB
    Then the answer's diagnostics hold no "SLOW_QUERY" note

  @integration
  Scenario: The widget editor shows the SLOW_QUERY note above the query's rows
    Given a query in the widget editor whose run answered with a SLOW_QUERY note
    Then a "Slow query" warning above the rows shows the note's message, fixes included
    And a run without the note shows no warning

  @unit
  Scenario: A keyset walk prints the notes of every page once
    Given "langwatch query run --page-by keyset" walks pages whose notes overlap, where a later page and the empty last page are each slow
    Then stderr carries each distinct note once, the later pages' notes included

  @unit
  Scenario: The CLI prints the SLOW_QUERY note verbatim
    Given "langwatch query run" or "langwatch chart run" gets an answer carrying a SLOW_QUERY note
    Then the command prints "SLOW_QUERY: " followed by the note's message, fixes included
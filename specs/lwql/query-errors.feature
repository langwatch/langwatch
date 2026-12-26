Feature: A query error tells the caller how to fix it

  As a coding agent (or any API client) calling the LangWatchQL query door
  I want a refusal to name exactly what I got wrong and what is actually available
  So that I can recover without guessing or re-reading the docs

  Issue: #8085.

  Rule: Use a function that is not supported

    @e2e @unimplemented
    Scenario: Use a function that is not supported
      Given a user with an API key with access to at least one project
      When they run a query using a function that is not supported
      Then they are told which functions are supported

    @unit
    Scenario: A FUNCTION_NOT_ALLOWED violation carries the complete allowlist
      Given the LangWatchQL function allowlist the validator enforces
      When a query calling a disallowed function is refused
      Then the violation's allowedFunctions is the complete, sorted, deduplicated allowlist
      And allowedFunctions equals the validator's own enforced set
      And the violation's message names GET /api/v1/query/schema as where the list lives

    @integration
    Scenario: The REST caller receives allowedFunctions on a function violation
      Given an authenticated API client
      When it submits a query calling a disallowed function
      Then the response's meta.violations entry for the refusal includes allowedFunctions

    @unit
    Scenario: The docs list every allowed function name, kept equal to the validator's allowlist
      Given docs/api-reference/query/overview.mdx
      Then it has a Supported functions section stating the list is served by GET /api/v1/query/schema
      And it lists every function name the validator allows
      And a diff test asserts the documented names equal the validator's allowlist

  Rule: Use a column or view that does not exist

    @e2e @unimplemented
    Scenario: Use a column or view that does not exist
      Given a user with an API key with access to at least one project
      When they run a query naming a column or view that does not exist
      Then they are told what exists

    @unit
    Scenario: A TABLE_NOT_ALLOWED violation names the views that exist
      Given the LangWatchQL view allowlist the validator enforces
      When a query names a view that is not on the allowlist
      Then the violation's availableViews lists every view the caller may query
      And availableViews is sorted and deduplicated

    @unit
    Scenario: A view qualified with another deployment's database is refused with the bare name
      Given a deployment serving the views from its own database
      When a query names a view qualified with a different database
      Then the query is refused with TABLE_NOT_ALLOWED
      And the message tells the caller to write the bare view name
      And availableViews lists the views by their bare names

    @unit
    Scenario: A GATED_COLUMN violation names the view's columns
      Given a view whose columns the validator knows
      When a query names a column that is not available on that view
      Then the violation's view names the view the column was read from
      And the violation's availableColumns lists that view's columns

    @unit
    Scenario: Every violation carries a corrective hint
      Given any LangWatchQL validation refusal, of any violation code
      Then every violation in the response carries a non-empty hint

  # Analytics ADR-010. The one window rule (timeWindowReads) labels every catalogued view read:
  # none (no condition on its time column), not-usable (a condition the scan cannot use: a
  # function of the column, an upper bound only, a bound under OR or only in HAVING),
  # reaches-scan (on a whole-history view, only a read the floor rewrite sends to its twin), or
  # after-dedup (a bound applied after a whole-history dedup, such as one in PREWHERE). A
  # SessionId literal on coding_session_events counts as a bound; a TraceId literal on traces
  # does not.

  Rule: A read of a view that reads its whole history first needs a lower bound the scan can use
    # A view reads its whole history first when it has a floored twin or a derived join: every
    # view whose bounded read the floor rewrite sends to a twin, whatever its dedup strategy.

    @unit
    Scenario: A read of a whole-history view with no usable lower bound is refused before it runs
      Given release_lwql_require_time_bound is on for every project the run reads
      When a statement reads traces, spans, trace_metrics, evaluations, coding_session_events or another view with a floored twin
      And the SELECT that reads it has no lower bound on the view's time column the scan can use
      Then the run is refused with HTTP 400 lwql_not_permitted before any statement is sent
      And meta.violations holds one TIME_RANGE_REQUIRED entry per such read, naming the view and its time column
      And each entry's hint holds "WHERE <col> >= {dashboard_context_period_start:DateTime}" and "WHERE <col> >= now() - INTERVAL 7 DAY" with the column filled in

    @unit
    Scenario: A refused read of a view whose time column is a month is shown a month bound
      Given release_lwql_require_time_bound is on
      When a statement reads simulation_metric_rollups, whose PartitionMonth is a YYYYMM month, with no lower bound
      Then its hint holds "WHERE PartitionMonth >= toYear({dashboard_context_period_start:DateTime}) * 100 + toMonth({dashboard_context_period_start:DateTime})"
      And its hint holds "WHERE PartitionMonth >= toYear(now() - INTERVAL 7 DAY) * 100 + toMonth(now() - INTERVAL 7 DAY)", written with functions a caller may call
      And the statement with that bound runs

    @unit
    Scenario: Reads with a lower bound the scan can use run as before
      Given release_lwql_require_time_bound is on
      When the bound is a literal, a parameter, now() minus an interval, subtractDays(now(), N), > or >=, written either way round, in WHERE, in a CTE body, or BETWEEN
      And the same holds for coding_session_events narrowed by a SessionId literal
      And for a view with no floored twin, such as trace_metrics_by_minute, with no bound
      Then the statement is sent and answers

    @unit
    Scenario: A bound that reaches a whole-history view only after its whole-history read is refused
      Given release_lwql_require_time_bound is on for every project the run reads
      When traces is bounded below on OccurredAt in PREWHERE, on the right side of a LEFT JOIN, through database.traces.column, through a qualifier a SELECT alias shares, or while a WITH spells its name
      Then the run is refused with TIME_RANGE_REQUIRED naming traces and OccurredAt, before any statement is sent
      And the hint says to move the bound into WHERE of the SELECT that reads traces
      And with the flag off the same statement runs as before

    @unit
    Scenario: A hidden view stays unnameable, whatever the flag says
      Given a caller who cannot see traces
      When they read traces with no bound
      Then the refusal is TABLE_NOT_ALLOWED, the same body as with the flag off

    @unit
    Scenario: Internal statements with no period run through a named exemption
      Given the Flight Deck's "any row ever" presence statements
      When they run with release_lwql_require_time_bound on
      Then they run through a service-only exemption that carries its reason
      And no transport's request schema carries the exemption, so a caller who sends one has it dropped

    @unit
    Scenario: The required window follows release_lwql_require_time_bound for every project a run reads
      Given release_lwql_require_time_bound is off, not wired, or off for one project of a fan-out
      When a statement reads a whole-history view with no usable bound
      Then it runs as before and earns UNBOUNDED_TIME_RANGE
      And a bounded read never asks the flag store

    @unit
    Scenario: A deployment with no LangWatchQL identity answers lwql_unavailable before the required window
      Given release_lwql_require_time_bound is on
      And the deployment has no LangWatchQL identity provisioned
      When a statement the policy accepts reads traces with no bound
      Then the run is refused with lwql_unavailable, not TIME_RANGE_REQUIRED
      And the flag store is not asked, since no statement could run

    @unit
    Scenario: A flag lookup that fails leaves the required window off and warns once
      Given the release_lwql_require_time_bound lookup throws or does not answer within a second
      When an unbounded read of traces runs
      Then it answers as with the flag off, and one warning is logged

    @unit
    Scenario: Saving a statement its run would refuse for want of a time window is refused with the same reason
      Given release_lwql_require_time_bound is on for every project the statement's run reads
      When a statement that reads a whole-history view with no usable lower bound is saved
      Then the save is refused with HTTP 400 lwql_not_permitted and the TIME_RANGE_REQUIRED violations its run would get
      And with the flag on for only some of those projects it saves, as its run would run
      And a statement that names no projects is judged by its own project's flag
      And a save that carries no protections is judged under the project's own
      And a bounded statement saves without asking the flag store
      And a statement the policy refuses for another reason, or any statement with the flag off or not wired, saves as before

    @integration
    Scenario: A widget or saved chart save is refused for want of a time window only while the flag is on
      Given a dashboard widget or a saved chart whose statement reads traces with no bound
      When it is created, or a widget's queries or a chart's definition are updated to it, with release_lwql_require_time_bound on for every project the query reads
      Then nothing is stored, the stored queries or definition are kept, and the refusal carries TIME_RANGE_REQUIRED naming traces
      And a widget query naming two projects is stored while the flag is on for only one of them
      And a widget, whose save carries no member's protections, is judged under the project's own
      And a bounded statement, or one the policy refuses for another reason, is stored with the flag on
      And with the flag off it is stored as before

    @unit @integration
    Scenario: The widget editor shows a save refused for want of a time window inline
      Given a member editing a widget on a board, or building a new one
      When Save is refused with lwql_not_permitted carrying TIME_RANGE_REQUIRED
      Then the editor stays open and shows "Not saved: this widget needs a time window" with the run's reason and rewrite
      And no failure notice is raised for it
      And a refusal that carries no TIME_RANGE_REQUIRED violation still raises the failure notice

    @unit
    Scenario: Every statement the product ships passes the required window
      Given every stock widget query, published example, skill statement and LangWatchQL docs statement
      When each is checked against the required window, for a member who sees everything and one with gated content
      Then none is refused

    @unit
    Scenario: An online evaluation query a skill prints runs inside its pass window
      Given a skill prints a query stored on an online evaluation, which holds no time bound of its own
      And release_lwql_require_time_bound is on
      When the online evaluation runs the query over a window
      Then the query is accepted and reads from the start of the window only

    @unit
    Scenario: UNBOUNDED_TIME_RANGE says whether the read had no condition or one the scan cannot use
      Given release_lwql_require_time_bound is off
      When a successful read has no lower bound its scan can use on a view's time column
      Then UNBOUNDED_TIME_RANGE's message is the one for its case, and its meta still names the view and the time column
        | case                       | message starts                                                   |
        | no condition               | <view> was read with no condition on <col>                      |
        | a condition the scan cannot use | <view> was read with a condition on <col> the scan cannot use |
      And both end "Add a bare lower bound, such as WHERE <col> >= {dashboard_context_period_start:DateTime}."
      And the message holds no number, so it never reads as an id or a count
      And the published diagnostic code set is unchanged

  Rule: A memory, scan or time refusal says which views it read and leads with the likeliest fix

    @unit @integration
    Scenario: A memory refusal names the views it read and leads with the hint for their window
      Given a run refused with query_memory_exceeded (HTTP 422, retryable as before)
      Then meta.reads lists each catalogued view read with view, timeColumn, window and the wide columns the statement referenced
      And the first tip is the hint for the first read in the order none, not-usable, then a read of wide columns
        | window                     | first tip                                                                                                        |
        | none                       | <view> was read with no lower bound on <col>, so it read the project's whole history. Add one in the SELECT that reads it: <rewrite>. |
        | not-usable                 | <view>'s condition on <col> is one the scan cannot use, so it read the project's whole history. Write a bare lower bound: <rewrite>. |
        | reaches-scan, after-dedup  | Reading <wide columns> of <view> is what needed the memory: read fewer of them, or a shorter period.            |
      And on traces the wide-column hint adds "For trace totals over a long period, query trace_metrics instead of traces."
      And on a view whose time column holds a YYYYMM month, such as simulation_metric_rollups, the read carries isMonth and <rewrite> bounds the month as toYear(<instant>) * 100 + toMonth(<instant>)
      And a read with no known cause keeps the registry's tips alone

    @unit @integration
    Scenario: Scan and time refusals carry the same reads
      Given a run refused with query_scan_limit_exceeded or query_timeout
      Then its code, status, retryable and duration are as before, and it carries the same meta.reads and leading hint

    @unit
    Scenario: A limit refusal on a view no filter makes cheaper says to read fewer columns
      Given a refused run that reads prompt_versions, whose rows PostgreSQL holds, with or without a condition on CreatedAt
      Then the read's window is "no-effect" and the hint proposes no time bound
      And the hint is "A time range or a filter on prompt_versions does not make this read shorter: read fewer columns, and leave out ConfigData if you can."
      And with no wide column read it ends "choose only the columns you need."
      And when every read is such a read, meta.ignoresTimeRange is true and the hint is the only tip of a time or scan refusal
      And on a memory refusal the registry's tips follow the hint, because a filter can still lower the memory used

    @unit
    Scenario: A timeout's advice fits the database that stopped the run
      Given a statement that reads prompt_versions, whose rows PostgreSQL holds, and a ClickHouse view
      When PostgreSQL cancels its read at the statement timeout
      Then the hint is the one for the PostgreSQL read, and it is the only tip
      And meta.ignoresTimeRange is true, even when the ClickHouse read has no lower bound
      When ClickHouse stops the same statement at its own time limit instead
      Then the hint, if any, is the one for the ClickHouse read, and the registry's tips follow
      And meta holds no ignoresTimeRange

    @unit
    Scenario: A table with no time column is not told to use a time range
      Given a timed-out run that reads only annotation_queue_scores, which PostgreSQL holds and which has no time column
      Then meta.reads lists it with the window "no-effect" and no timeColumn
      And meta.ignoresTimeRange is true
      And the only tip is "A time range or a filter on annotation_queue_scores does not make this read shorter: choose only the columns you need."

    @unit
    Scenario: A refusal's reads and hint carry no SQL, literal, project or twin name
      Given a refused run whose statement holds a literal
      Then meta.reads, the tips and the message hold catalog names only: no statement, literal, project id, ClickHouse text or floored twin name
      And the ClickHouse error stays in reasons, as before

    @unit
    Scenario: A limit refusal leaves out a time column the caller may not see
      Given a refused run by a caller from whom the view's time column is withheld
      Then meta.reads leaves out the time column
      And the leading hint says "its time column" and does not name the column

    @unit
    Scenario: A memory refusal is classified from the server's structured code, never its text
      Given a ClickHouse 241 refusal, whether its text says "(total)" or a statement quotes that text
      Then it is query_memory_exceeded at 422 with the per-query tips, as on main
      # The driver exposes only code 241 and type MEMORY_LIMIT_EXCEEDED for both limits, so a
      # server-wide hit cannot be told apart without reading the message text (ADR-010).

    @unit
    Scenario: A limit refusal's log line names the views it read, never its hint or SQL
      Given a run refused on a limit
      Then the one failure line carries the code and each read's view, window and wide columns
      And never the statement, a literal, the hint or a time column

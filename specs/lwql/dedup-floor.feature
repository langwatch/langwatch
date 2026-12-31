Feature: A read bounded below on evaluation_metrics.OccurredAt deduplicates only from that bound
  evaluation_metrics keeps each evaluation's latest version with an IN set over every evaluation
  of the project, with no time bound, so the attribution widgets ran out of memory even with spill
  on. The fold writes OccurredAt as the running max of an evaluation's event times, so a newer
  version is never earlier than an older one. When a statement bounds OccurredAt below, the
  executor reads the view's floored twin, whose dedup reads only versions from that bound. Why:
  modules/analytics/adrs/005-evaluation-metrics-dedup-floor.md.

  @unit @integration
  Scenario: A read bounded below on OccurredAt deduplicates only from that bound
    Given evaluations with a version before the window and the latest inside it
    And evaluations with a version inside the window and the latest after it
    And an evaluation with a single version inside the window
    When a statement reads evaluation_metrics with OccurredAt at or after the window's start
    Then the executor sends it to evaluation_metrics__floor from that start
    And it returns the rows the whole-history view returns

  @unit @integration
  Scenario: A read bounded on another column keeps the whole-history dedup
    Given a statement that windows evaluation_metrics on UpdatedAt
    Then the executor sends it as written
    And it returns the rows the whole-history view returns

  @unit @integration
  Scenario: A read with no window keeps the whole-history dedup
    Given a statement that reads evaluation_metrics with no time condition
    Then the executor sends it as written

  @integration
  Scenario: Of two evaluations, only the one whose latest version is inside the window is read
    Given one evaluation whose latest version is inside the window
    And one whose latest version is before the start, and one whose latest version is after the end
    When a statement reads evaluation_metrics bounded on OccurredAt to the window
    Then it returns only the first evaluation's latest version, as the whole-history view does

  @unit
  Scenario: A bound that cannot filter the view first is not pushed
    Given a statement whose only bound on OccurredAt is an upper bound, inside an OR, reads a column, is shadowed by a select alias, sits on the outer side of a LEFT JOIN, or is unqualified beside a second table
    And the cases where the bound is NULL or calls a function outside the query-constant allow-list
    And the case where the table qualifier is also a select alias
    Then the executor sends it as written

  @unit @integration
  Scenario: A bound in another time zone floors from the same instant
    Given a statement bounded below on OccurredAt by a time written in Asia/Tokyo
    When the executor sends it to evaluation_metrics__floor
    Then the twin's bound is that instant in the server's time zone
    And it returns the rows the whole-history view returns

  @unit
  Scenario: Of several lower bounds on the floor column, the twin reads from the latest
    Given a statement bounded below on OccurredAt one year back and again one month back
    When the executor sends it to evaluation_metrics__floor
    Then the twin's bound is the later of the two, whichever order they are written in

  @unit
  Scenario: A caller cannot read the floored twin directly
    Given a statement that names evaluation_metrics__floor by name, quoted, database-qualified, under an alias, in a subquery, behind a WITH of the same name, in a JOIN, in a UNION or as a table function
    Then the validator refuses it

  @integration
  Scenario: A floored twin returns only the calling tenant's rows
    Given a floored twin of each view and rows seeded for two tenants
    When the restricted identity of one tenant reads the twin from a floor before every seeded row
    Then it returns rows, and every row is that tenant's

  @unit
  Scenario: A floored twin missing a column of its view is rebuilt
    Given a floored twin that ClickHouse reports lacking a catalog column of its view, or a twin with no column data beside a view that lacks one
    Then the reconvergence check names the twin as drift

  @unit
  Scenario: A read the twin cannot answer yet is sent as written
    Given a deployment where evaluation_metrics__floor is not provisioned yet
    When the floored statement is refused as unavailable, which a missing twin maps to
    Then the executor sends the statement as written and returns its rows
    And a deployment missing the view itself still refuses as unavailable

  @unit
  Scenario: A read the key map does not cover yet is refused, never sent as written
    Given a pushed organisation whose key map does not cover the run yet
    When the floored statement is refused as unavailable, marked retryable
    Then it is refused lwql_unavailable without a second try as written
      # a key map catching up is no missing twin: the view as written fails the same check

  @unit
  Scenario: A twin the server reports as an unknown table function is unavailable
    Given a floored statement on a deployment where the twin is not provisioned yet
    When ClickHouse refuses it with UNKNOWN_FUNCTION naming the twin as an unknown table function
    Then the executor refuses it as unavailable, so the floor sends the statement as written
    And an unknown table function that is not a twin the statement reads keeps its old refusal
    And an unknown native function in a floored statement keeps its old refusal
    And an unknown app function in a floored statement still refuses as app function unavailable

  @integration
  Scenario: A dated widget read on a deployment missing its floored twin answers as written
    Given the stock spend widget, which reads trace_metrics bounded to the board's period
    And a deployment where trace_metrics__floor exists, and then one where it was never provisioned
    When the widget is read through the shipped executor on each
    Then the first reads the twin, the second is sent as written after the twin is refused
    And both return the rows and completeness total the statement returns as written
    And the floored read on its own is refused as unavailable over ClickHouse's UNKNOWN_FUNCTION (46)

  @unit
  Scenario: A read the twin's grant does not cover yet is sent as written
    Given a deployment where evaluation_metrics__floor exists but its grant has not landed yet
    When the floored statement is refused for access
    Then the executor sends the statement as written once and returns its rows
    And a deployment that denies the view itself still refuses as provisioning incomplete

  # Latest-in-order views (analytics ADR-006, amendment 2026-11-16): the caller's bound cannot
  # reach the table through LIMIT 1 BY, so a widget read every version the tenant ever wrote.

  @unit
  Scenario: A read bounded below on a latest-in-order view's floor column reads its floored twin
    Given a statement that reads trace_metrics bounded below on OccurredAt
    And a bound that takes the least of two query constants
    When the executor sends it
    Then it reads the view's floored twin from that bound

  @unit
  Scenario: A read bounded below on evaluations.ScheduledAt or simulations.StartedAt keeps the whole-history dedup
    Given a statement that reads evaluations bounded below on ScheduledAt or simulations on StartedAt
    And a newer version of a row in either can carry an earlier value of that column than an older one
    And release_lwql_keyed_floor_more_views is off for the run
    When the executor sends it, as a stock query or as a saved widget's own read
    Then it reads the view as written, with no floored twin

  @unit
  Scenario: A floored twin of a latest-in-order view reads the source from its bound before LIMIT 1 BY
    Given trace_metrics, which declares a floor column
    When its floored twin is provisioned
    Then the twin reads its source table from the bound before it keeps one version per key
    And a latest-in-order view whose dedup declares no floor column gets no twin

  # spans (analytics ADR-005, amendment 2026-12-14): FINAL over stored_spans merges every version
  # in each partition the caller's bound keeps, so a one-hour read of SpanAttributes ran out of
  # memory. StartTime is the engine's version, so a version below the bound is never a survivor.

  @unit @integration
  Scenario: A spans read bounded below on StartTime merges only the versions from it
    Given spans, which reads stored_spans with FINAL and whose version column is StartTime
    And spans with a version before the window and their latest inside it, inside it and after it
    And a span written twice with the same StartTime
    When a statement reads spans with StartTime at or after the window's start
    Then the executor sends it to spans__floor from that start
    And the twin filters stored_spans on StartTime in PREWHERE, before FINAL merges the versions
    And it returns the rows the whole-history view returns
    And a read bounded only above, or on EndTime, is sent as written

  @integration
  Scenario: Every stock read of evaluations bounded below on ScheduledAt reads the view as written and returns its rows
    Given evaluation runs whose versions are written on either side of each stock bound
    And release_lwql_keyed_floor_more_views is off for the run
    When each stock query that bounds evaluations below on ScheduledAt is read as written and as the executor sends it
    Then the executor sends every read of evaluations to the view itself, with no floored twin
    And it returns the rows the statement returns as written

  @unit
  Scenario: A completeness report on a floored view reads its floored twin
    Given a windowed statement over trace_metrics, which declares a floor column
    When the completeness report beside it is read
    Then it reads trace_metrics__floor from the window's start, and keeps the range from start to end
    And when the twin is not provisioned yet it is read as written and still reports
    And a report over traces reads traces__floor from the window's start, with no release flag on

  @unit
  Scenario: Every trace_metrics and traces read of the changes and capability-gap stock queries reads its floored twin
    Given the stock queries for model and prompt changes and for capability gaps
    When the executor sends them, with no release flag on
    Then every read of trace_metrics goes to its floored twin
    And every read of traces goes to traces__floor

  @unit
  Scenario: Every deduplicated view floors a bounded read or says why it cannot
    Given every catalog view whose dedup strategy, the shipped default included, is not none
    Then each that declares a floor column provisions exactly one floored twin
    And each breaks no clause of the history-bound rule: it floors or its catalog entry carries a history exemption with a reason
    And a keyed floor carries a debt that waives rows read, naming its issue
    And the views each kind of exemption covers are pinned by name, so a change to them shows in review
    And the views still read over their whole history are counted, so a new one is a visible change

  @unit
  Scenario: Each clause of the history-bound rule names itself when broken
    Given a view that breaks one clause of the history-bound rule
    When its history bound is read
    Then the clause is named: no floor and no exemption, a keyed floor with no debt, a join whose select does not read from the floor, no time column, a time column that is not a date, a debt with no issue, an exemption with no reason, or an excuse with no reason
    And a debt is let off only the clauses its excuses name, each with its own reason

  # Derived views (analytics ADR-006): each floors on its time column. Keyed by default, which is
  # exact whatever the writer does; stable only where the override cites a writer that never moves
  # the time column earlier.

  @unit
  Scenario: A bounded read of a derived view whose writer keeps its time column reads its stable twin
    Given logs, whose TimeUnixMs is in its dedup key
    When a statement reads it bounded below on TimeUnixMs
    Then it reads logs__floor from the bound
    And the twin keeps only the versions from the bound, then the latest of each

  @unit @integration
  Scenario: The floored twin of coding_tool_results joins every request body of the traces with a tool call from its bound
    Given coding_tool_results, tool-call spans joined to the request bodies of their traces
    When a statement reads it bounded below on StartTime
    Then it reads coding_tool_results__floor from the bound
    And the twin joins every request body of each trace with a tool call from the bound, with no cut on the bodies' time
    And a trace whose tool calls all precede the bound gets no body

  @integration
  Scenario: A tool result's twin returns every request body the view does, however long before the window the trace began
    Given a trace whose request body was written a month before its tool call
    When the twin and the view are read from a bound a day before the call
    Then both return the same rows, EXCEPT ALL empty both ways, and the twin returns some
    And the call's printed text comes from the month-old body

  @unit
  Scenario: A twin over a coarser time column truncates the floor down to that column's type
    Given governance_daily_cost_rollup, whose Day is a Date, and governance_hourly_kpis, whose HourBucket is a DateTime
    When their floored twins are provisioned
    Then each takes its floor as a DateTime64(3) parameter, the type the rewrite passes
    And compares it to the time column cast down to the column's type, never after the caller's bound

  @unit
  Scenario: A derived view whose writer can move its time column earlier takes a keyed twin
    Given billing_events, whose writer can write an older EventTimestamp in a newer version
    When its floored twin is provisioned
    Then the twin keeps every version of each key with a version from the bound, hashed with the tenant first
    And its catalog entry owes rows read, naming its issue

  @unit
  Scenario: The PostgreSQL views share one class exemption, their count pinned
    Given the PostgreSQL-resident views of the catalog
    Then each takes the one class debt exemption, as none is measured yet
    And their count is pinned, so a new PostgreSQL view is a deliberate change

  # The history bound, measured (lwql-history-bounded.integration.test.ts): two projects with the
  # same last hour before a fixed anchor, then 30 and 300 days of history at 500 rows a day, in
  # every source the ClickHouse views read. A slope is the rows or bytes a read takes past the
  # 30-day project's, as a share of the rows the 300-day one adds: an unbounded read scores about 1.

  @integration
  Scenario: A bounded read of every ClickHouse view reads no more for a longer history, unless a debt waives it
    Given the two projects
    When every ClickHouse view is read over the hour as a caller sends it, to its twin where it has one, under the shipped limits
    Then its rows read and its bytes read each have a slope of at most 0.2
    And a debt that waives rows read waives both slopes, its bytes following the rows its twin keeps
    And that twin reads at most 1.5 times its plain view's bytes, for either project, and still bounds memory
    And a debt that waives all is unchecked; any other view is refused for neither project
    And coding_session_events is read with its declarations copy marked, as reconvergence leaves it

  @integration
  Scenario: The plain view of every floored view reads the longer history
    Given the two projects
    When each floored view is read over the hour as written
    Then its rows read have a slope of at least 0.5, so the seed exercises what its twin bounds
    And a FINAL view without a join is left out, as its partitions already keep the caller's bound
    And so is a settled view, whose GROUP BY keeps the time column, so the caller's bound reaches the scan
    And a plain read refused for memory on the 300-day project alone counts as reading the longer history; any other refusal fails

  @integration
  Scenario: Every floored twin returns its plain view's rows over a long history
    Given the 300-day project
    When each floored view is read over the hour through its twin and as written
    Then the twin returns rows, and none is only in the twin or only in the view

  @integration
  Scenario: Every joined view's twin joins rows for both projects
    Given the two projects
    When each joined view is read over the hour through its twin
    Then for each project some rows carry a value only its join can give

  @integration
  Scenario: A view whose debt waives rows read keeps its memory flat as history grows
    Given the two projects
    When each such view is read over the hour, one view at a time, once per project where that first peak is clearly inside the bound and three times where it is not
    Then the 300-day project's median peak memory is at most 1.5 times the 30-day one's, once above 16 MiB
    And a debt that also waives memory may peak higher, but fails as stale, asking to waive rows read only, once the 300-day project's peak is at most 16 MiB, the query's fixed cost

  @integration
  Scenario: Over 90 days a keyed or joined twin takes no more memory than its plain view, within noise
    Given the 300-day project
    When each keyed or joined view is read over 90 days through its twin and as written, once each where the first pair is clearly inside the bound and three times where it is not
    Then the twin's median peak memory is at most 1.1 times the plain view's, once above 16 MiB
    And the twin is refused only where the plain view is refused too
    And a twin whose debt waives memory peaks no more than 1.5 times the plain view's

  @integration
  Scenario: A history debt the measurement no longer needs fails, asking for its entry to be deleted
    Given the two projects
    When each view with a debt is read over the hour
    Then a debt whose every waived metric has a slope of at most 0.05 fails, naming the view

  @integration
  Scenario: coding_session_events returns the same rows from the declarations copy once it is marked
    Given sessions of ten events with three declarations each, one session straddling the hour's start
    When coding-agent's declarations copy is marked filled and coding_session_events is provisioned again
    Then the view and its twin both read the copy
    And both return, for the 300-day project over the hour, the rows the view gave from the session events

  # Keyed floor (analytics ADR-006, amendment 2026-12-11): traces.OccurredAt can fall between
  # versions, so its twin keeps every version of each key with any version from the bound.

  @unit
  Scenario: The keyed floored twin of traces keeps every version of each key with a version from the bound
    Given traces, whose dedup declares a keyed floor on OccurredAt
    When its floored twin is provisioned
    Then the twin keeps the keys whose sipHash128 of the tenant and the trace is among those with a version at or after the bound
    And it keeps each such key's whole row at its newest version and tie-break by a set led by the sort key, one per key, with no ORDER BY, so its memory does not follow the parts history adds
    And the tenant column leads every hash
    And a keyed floor on a view whose tenant column is not a dedup key is refused at provisioning, naming the view

  @unit
  Scenario: A bounded traces read reads its keyed floored twin
    Given a statement that reads traces bounded below on OccurredAt
    And no release flag is on for the run
    When the executor sends it
    Then it reads traces__floor from that bound, each reference of a self-join from its own bound

  @unit
  Scenario: The keyed floored twins of evaluations and simulations keep every version of each key with a version from the bound
    Given evaluations, keyed floor on ScheduledAt, and simulations, keyed floor on StartedAt
    When their floored twins are provisioned
    Then each twin keeps the keys whose sipHash128 of the tenant and the run id is among those with a version at or after the bound
    And it keeps each such key's whole row at its newest version and tie-break by a set led by the sort key, one per key, with no ORDER BY

  @unit
  Scenario: Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag
    Given bounded reads of traces, evaluations, simulations and coding_sessions on their time columns
    When release_lwql_keyed_floor_more_views is on, all four are sent to their keyed twins
    And when it is off, traces alone is sent to its keyed twin and the other three are sent as written
    And a run asks only the flags of the flagged keyed-floor views its statement names, so a run that names only traces asks none

  @integration
  Scenario: The keyed floored twins of evaluations and simulations return the rows each view returns for every window
    Given runs of each whose newer version carries an earlier time, whose time moves back then forward, whose only version at or after a floor is the middle one, and whose tied versions straddle a floor
    And release_lwql_keyed_floor_more_views is on for the run
    When each bounded read is sent, before, between, equal to and after those times, with >= and with >
    Then it reads the view's keyed twin and returns the view's rows, the expected number and EXCEPT ALL empty both ways
    And a key whose newest version is before the bound returns that newest version, never the older one the floor let in

  @integration
  Scenario: A bounded evaluations or simulations read is sent as written when release_lwql_keyed_floor_more_views is off
    Given the same runs, with release_lwql_keyed_floor_more_views off for the run
    When a read of each bounded below on its time column is sent
    Then it is sent as written and returns the view's rows

  @unit
  Scenario: The keyed floored twin of coding_sessions cuts its in-tuple dedup set to the sessions with a version from the bound
    Given coding_sessions, an in-tuple view grouped by tenant and session, whose dedup declares a keyed floor on StartedAt
    When its floored twin is provisioned
    Then the GROUP BY that picks each session's latest version reads only the sessions whose sipHash128 of the tenant and the session is among those with a version at or after the bound
    And the outer scan is not floored

  @unit
  Scenario: A bounded coding_sessions read follows release_lwql_keyed_floor_more_views
    Given a statement that reads coding_sessions bounded below on StartedAt
    Then the run asks for release_lwql_keyed_floor_more_views and no other flag
    And with it off the view is not floorable and the read is sent as written
    And with release_lwql_keyed_floor_more_views on it is floorable and the read is sent to coding_sessions__floor from that bound

  @integration
  Scenario: The keyed floored twin of coding_sessions returns the rows the view returns, with the flag on and off
    Given sessions whose newest version carries an earlier StartedAt than an older one, whose StartedAt moves forward, and whose only version at or after a floor is the middle one
    When each bounded read is sent, before, between, equal to and after those times, with >= and with >
    Then with release_lwql_keyed_floor_more_views on it reads the keyed twin and returns the view's rows, the expected number and EXCEPT ALL empty both ways
    And with it off it is sent as written
    And a session whose newest version is before the bound returns that newest version, never the older one the floor let in
    And for a session id under two tenants, where only tenant B's version reaches the window, tenant A reads nothing from the twin

  @integration
  Scenario: The keyed floored twins of evaluations, simulations and coding_sessions are measured against their views over a long history
    Given each view holds a few hundred keys whose every version sits weeks before the window
    When a read bounded below from day 2 is sent with release_lwql_keyed_floor_more_views on, and as written
    Then the twin returns the view's rows, EXCEPT ALL empty both ways
    And the rows read and peak memory of both are logged, with no claim that the twin reads fewer rows, since its key set prunes no part of the outer read

  @integration
  Scenario: The keyed floored twin of traces returns the rows the view returns for every window
    Given traces whose newer version carries an earlier anchor, whose anchor moves back then forward, whose only version at or after a floor is the middle one, and whose tied versions straddle a floor
    When the keyed twin and the view are read with the same bound, before, between, equal to and after those anchors, with >= and with >
    Then both return the expected number of rows and EXCEPT ALL is empty both ways
    And the twin returns each key's latest version, never the newer-looking version the floor let in
    And for a key whose two rows tie on version and every tie-break, the twin and the view each return one of those rows whole
    And a self-join with a bound on each side returns the view's rows
    And FINAL, printed beside, is not the reference: its partition pruning drops a newer version an anchor moved back

  @integration
  Scenario: A count named like traces is read through its twin and counts what the view does
    Given traces for one tenant, bounded below on OccurredAt
    When "SELECT count() AS traces FROM traces" with that bound runs through the floor rewrite and the restricted executor
    Then the statement it sends reads traces__floor, and ClickHouse runs it
    And it counts the rows the plain view counts for the same bound, which are more than none

  @integration
  Scenario: The keyed floored twin of traces returns only the calling tenant's rows
    Given two tenants holding the same TraceId, tenant A's versions all before the window and tenant B's inside it
    When each reads the keyed twin as the restricted identity
    Then tenant A gets the view's rows and none of tenant B's, and nothing for a window only tenant B reaches
    And tenant B gets its own version and none of tenant A's
    And a key reading both tenants gets the union the view gives it
    And tenant A's read reads no more bytes when tenant B's history grows tenfold

  @unit
  Scenario: The keyed floor of traces needs no release flag
    Given a bounded traces read
    When it runs with no flag lookup wired, with every flag off, or with a lookup that throws
    Then the read is sent to traces__floor and answers
    And the run asks the flag store nothing

  @unit
  Scenario: release_lwql_keyed_floor_more_views follows every project a run reads
    Given a bounded evaluations read
    When the flag is on for every project the run reads
    Then the read is sent to evaluations__floor
    And with no flag lookup wired, with the flag off, or with it off for one project of a fan-out, the read is sent as written
    And a run that reads no view behind the flag never asks for it

  @unit
  Scenario: A LangWatchQL release flag rolled out to an organisation is on for its projects
    Given release_lwql_keyed_floor_more_views or release_lwql_require_time_bound is on for one organisation only
    When a run reads a project of that organisation
    Then the flag is on for the run, because the lookup names the project's organisation
    And for a project of another organisation it is off

  @unit
  Scenario: The completeness read follows the run's keyed floor
    Given a bounded traces read that follows the board's period
    When it runs and its completeness report is read, with no flag lookup wired or with every flag off
    Then both reads are sent to traces__floor, so the report counts the rows the run read

  @integration
  Scenario: A bounded traces read on a deployment missing its keyed twin answers as written
    Given traces__floor is provisioned
    When a bounded traces read runs
    Then it is sent to the keyed twin and no warning is logged
    When the keyed twin is dropped and the read runs again
    Then the read is sent as written, answers the same rows, and one warning is logged carrying the refusal code and no SQL or twin name

  @unit
  Scenario: A flag lookup that fails leaves the keyed floor off and warns once
    Given a bounded evaluations read
    When the lookup for release_lwql_keyed_floor_more_views throws, or does not answer within one second
    Then the read is sent as written and answers
    And one warning is logged

  @unit
  Scenario: A request cannot supply, declare or assign a twin's own parameter
    Given a request that supplies lwql_floor or lwql_trace_ids in its parameters, declares either, or assigns either by alias, WITH or SET
    And an alias or WITH name spelt with an escape, in backticks or double quotes, counts as assigning it
    When it runs, with the release flags off or on
    Then it is refused as lwql_reserved_parameter_supplied, HTTP 400, naming the parameter
    And a double-quoted name that holds an escape is named as written, since ClickHouse decodes it and the parser does not
    And a double-quoted alias holding an escape that spells no twin parameter, as "a\x41", is refused the same way
    And a backslash inside a string literal, as match(TraceName, '\\d+') or LIKE 'a\\_b', is no name and runs
    And the executor receives no statement

  # One window rule: the floor rewrite and the window report read the same lower-bound recogniser.

  @unit
  Scenario: The walk records each block's scan-usable lower bounds and key equalities
    Given a SELECT block's WHERE and PREWHERE
    When the walk records the block
    Then a column bounded below by a query constant is recorded as written, its qualifier kept, and a database-qualified one as view.column
    And a bound inside a function, an upper bound only, a bound under OR, a bound that reads a column, a bound in HAVING only, or one on a SELECT or WITH alias of the column's name is not
    And an equality of a column with a literal or a parameter is recorded as a key equality, and a membership test is not

  @unit
  Scenario: Each view read says whether its window reaches the scan
    Given a statement's reads of catalogued views with a time column
    When the window rule reads them
    Then each read reports none, not-usable, after-dedup or reaches-scan, and the wide columns its block references
    And a bound on another table's column of the same name does not bound the read
    And an equality of coding_session_events' SessionId with a constant reaches the scan, as ADR-006 2026-12-11 amendment (d) measured, while a TraceId equality on traces does not

  @unit
  Scenario: A rollup read bounded below on its partition month reads only the partitions from that month
    Given simulation_metric_rollups, an aggregating rollup partitioned by a YYYYMM month
    When a read bounds PartitionMonth below
    Then the rewrite sends the bound month's first day to its floored twin
    And the twin reads only the partitions from that month, before its GROUP BY merges the states

  @unit
  Scenario: A whole-history view's bound reaches the scan only on a read the floor rewrite floors
    Given a coding_session_events or traces read bounded below on its time column, with the keyed floor on
    When the window rule and the floor rewrite read the same statement
    Then the read reports reaches-scan exactly when the rewrite sends it to its floored twin
    And a bound in PREWHERE, on the non-leftmost side of a LEFT JOIN, on a read a WITH name spells, on a qualifier a SELECT alias shares, or on a statement naming database.view.column reports after-dedup

  @unit
  Scenario: A bound on a view read through ARRAY JOIN, or beside a SELECT alias named like the view, still reaches the scan
    Given a read bounded below on its view's time column, with the keyed floor on
    When the view is read through an ARRAY JOIN, or a SELECT alias is named like the view
    Then the read reports reaches-scan and the rewrite sends it to its floored twin
    And a bound beside a SELECT alias named like the view's explicit table alias still reports after-dedup

  @unit
  Scenario: A spans bound only in PREWHERE applies after the whole-history read
    Given a spans read bounded below on StartTime
    When the window rule reads it
    Then a bound only in PREWHERE reports after-dedup, as the floor rewrite reads only WHERE
    And the same bound in WHERE reports reaches-scan
    And the change is deliberate: spans once reported a PREWHERE bound as reaching the scan
    And now a bound the floor cannot use is reported as applying after the whole-history read

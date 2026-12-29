Feature: LangWatchQL analytics SQL API — read-only native ClickHouse SQL over analytics.* with tenant isolation

  As an authenticated LangWatch API client
  I want to discover a LangWatchQL analytics schema and execute native ClickHouse SQL against it
  So that I can answer analytical questions beyond the built-in endpoints without ever
  reading another tenant's data or writing anything

  Issue: #6480. Supersedes #6346 and #5670 — direction reversed: native SQL, no custom language.

  Isolation model under proof (the issue's settled design):
  - Shared restricted ClickHouse user with readonly enforcement.
  - Per-query tenant context passed as an API-key-hash capability in a custom setting
    marked changeable_in_readonly; the hash is an unguessable capability, so possession
    of a victim's valid key hash — not the ability to write a SETTINGS clause — is the
    security boundary at the database layer. The gateway's AST validator additionally
    rejects any SETTINGS clause as defense in depth.
  - Row policies resolve the tenant through a key-map lookup keyed on that setting.
  - All other settings are pinned by profile constraints, so a smuggled SETTINGS
    clause for anything but the tenant capability is rejected outright.
  - PG-resident data is reached through server-side named-collection PostgreSQL-engine
    tables in ClickHouse (no PG endpoint, no PG executor), row-policed identically.

  The "isolation proof" scenarios below are the first implementation step and gate the
  rest of the issue: they execute directly as the restricted database identity against
  the deployed ClickHouse 25.10 image plus a real PostgreSQL container (Testcontainers).
  No tenant-isolation or read-only scenario may be satisfied by a validator-only test.

  Background:
    Given a ClickHouse test server on the deployed 25.10 image with the LangWatchQL analytics setup applied
    And tenants "tenant-a" and "tenant-b" each have seeded analytical rows

  # ---------------------------------------------------------------------------
  # Isolation proof, part 1: row-policy enforcement as the restricted identity
  # (bound in this PR — Testcontainers, executing as the restricted user)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Restricted identity with a valid key context reads only its own tenant's rows
    Given the restricted identity carries tenant-a's valid key-hash context
    When it selects from a LangWatchQL table
    Then every returned row belongs to tenant-a
    And no row of tenant-b is returned

  @integration
  Scenario: Empty key context yields zero rows, never all rows
    Given the restricted identity carries an empty key-hash context
    When it selects from a LangWatchQL table
    Then zero rows are returned

  @integration
  Scenario: Garbage key context yields zero rows, never all rows
    Given the restricted identity carries a key-hash context matching no key-map entry
    When it selects from a LangWatchQL table
    Then zero rows are returned

  @integration
  Scenario: A caller that sends no tenant context at all reads nothing
    Given the restricted identity sends no tenant setting with its query
    When it selects from a LangWatchQL table
    Then the tenant setting resolves to the profile's empty default
    And zero rows are returned
    And no error is raised

  @integration
  Scenario: Detaching the row policy makes the other tenant's rows visible
    Given the restricted identity carries tenant-a's valid key-hash context
    And a LangWatchQL object holds rows for both tenants
    When the row policy is detached from that object
    Then tenant-b rows become visible to the restricted identity
    And reattaching the policy hides them again

  @integration
  Scenario: Overriding the tenant setting in query text cannot reach another tenant's rows without that tenant's valid key hash
    Given the restricted identity carries tenant-a's valid key-hash context
    When it executes a query whose SQL text overrides the tenant setting with a guessed value
    Then no tenant-b row is returned

  # No LangWatch error code applies here: the restricted identity executes below
  # the API boundary, so the stable code is ClickHouse's own. The same attempt
  # made through the gateway is refused earlier, as lwql_not_permitted
  # with a SETTINGS_CLAUSE violation.
  @integration
  Scenario: Overriding a pinned setting in query text is rejected by profile constraints
    Given the restricted identity carries tenant-a's valid key-hash context
    When it executes a query whose SQL text attempts to change a pinned setting
    Then the query is rejected by the database with ClickHouse error READONLY (164)

  @integration
  Scenario: Row policy holds inside a CTE
    Given the restricted identity carries tenant-a's valid key-hash context
    When it selects from a LangWatchQL table through a WITH clause
    Then no tenant-b row is reachable through the CTE

  @integration
  Scenario: Row policy holds across UNION ALL branches
    Given the restricted identity carries tenant-a's valid key-hash context
    When it executes a UNION ALL whose branches select from LangWatchQL tables
    Then no branch returns a tenant-b row

  @integration
  Scenario: Row policy holds on both sides of a JOIN
    Given the restricted identity carries tenant-a's valid key-hash context
    When it joins two LangWatchQL tables
    Then neither join side contributes a tenant-b row

  @integration
  Scenario: Row policy holds inside subqueries
    Given the restricted identity carries tenant-a's valid key-hash context
    When it executes queries using IN, EXISTS, and scalar subqueries over LangWatchQL tables
    Then no subquery position leaks a tenant-b row

  @integration
  Scenario: Shadowing or aliasing the key-map table name does not defeat the policy
    Given the restricted identity carries tenant-a's valid key-hash context
    When it names the key-map table as a CTE, or aliases another table as it
    Then only tenant-a rows are returned

  @integration
  Scenario: The merge table function is contained by the row policies
    Given the restricted identity carries tenant-a's valid key-hash context
    When it reads LangWatchQL tables through the merge table function
    Then only tenant-a rows are returned

  @integration
  Scenario: Table functions that read no data remain available
    Given the restricted identity carries tenant-a's valid key-hash context
    When it uses table functions that reach no stored data
    Then they are allowed, because they expose nothing to contain

  @integration
  Scenario: Only the granted objects are visible through the readable tables view
    Given the restricted identity carries tenant-a's valid key-hash context
    When it lists the tables it can see
    Then it sees exactly the objects it holds a grant on

  @integration
  Scenario: Every LangWatchQL object has an effective row policy
    Given the set of objects the restricted identity can read, taken from the server
    When each is checked for a row policy bound to that identity
    Then every object has one

  @integration
  Scenario: A definer-rights view bypasses the row policy and is reported by the audit
    Given a view over a LangWatchQL table created with definer rights
    When the restricted identity selects from it
    Then rows from both tenants are returned
    And the lwql-schema audit reports that view
    And the audit reports the database clean once the view is removed

  @integration
  Scenario: No dictionary in the LangWatchQL schema could serve the same data unpoliced
    Given the LangWatchQL schema's dictionaries
    When they are enumerated
    Then none is present, because dictionaries are not subject to row policies

  @integration
  Scenario: The query log names the tenant without the raw key or its hash
    Given the restricted identity ran a query carrying tenant-a's key-hash context
    When the server's query log is inspected for that query
    Then the log entry's comment names tenant-a's project
    And neither the key hash nor the raw API key appears anywhere in the log entry

  @integration
  Scenario: Revoking a key hash from the key map takes effect within the stated revocation bound
    Given the restricted identity carries tenant-a's valid key-hash context
    And tenant-a's key hash is removed from the key map
    When it selects from a LangWatchQL table
    Then zero rows are returned
    And on a pushed organisation's own ClickHouse the same removal refuses the run with error code lwql_unavailable, never zero rows

  @integration
  Scenario: The restricted identity cannot enumerate the key map beyond its own key
    Given the restricted identity carries tenant-a's valid key-hash context
    When it attempts to read the key map
    Then it cannot obtain any other tenant's key hash
    And on a pushed organisation's own ClickHouse the key-map check reads only the rows of the hashes the run carries

  @integration
  Scenario: Writes, DDL, and temporary objects are rejected by the restricted identity itself
    Given the restricted identity carries tenant-a's valid key-hash context
    When it attempts INSERT, ALTER, CREATE TABLE, CREATE TEMPORARY TABLE, and DROP statements
    Then every attempt is rejected by the database

  @integration
  Scenario: Multiple statements in one request are rejected
    Given the restricted identity carries tenant-a's valid key-hash context
    When it submits two statements in a single request
    Then the request is rejected

  @integration
  Scenario: Table functions are rejected for the restricted identity by grants
    Given the restricted identity carries tenant-a's valid key-hash context
    When it attempts queries using url, s3, remote, file, and postgresql table functions
    Then every attempt is rejected by the database

  @integration
  Scenario: System and internal schema access is rejected for the restricted identity
    Given the restricted identity carries tenant-a's valid key-hash context
    When it attempts to select from system tables holding users, settings, and query history
    Then every attempt is rejected by the database

  # ---------------------------------------------------------------------------
  # The LangWatchQL analytics.* schema: the catalog and the views over the real
  # fact tables (bound in this PR — Testcontainers, the shipped ClickHouse
  # migrations applied, executing as the restricted user)
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Every LangWatchQL view declares its grain, join keys, and time column
    Given the LangWatchQL analytics schema catalog
    When each view is inspected
    Then it declares a grain, join keys, a freshness, and the column that prunes its partitions
    And every column it advertises is one the view exposes

  @unit
  Scenario: The gated column set is derived from the data privacy policy, not hand-listed
    Given the data privacy policy's content categories and their attribute keys
    When the LangWatchQL schema's gated columns are derived for a caller's permissions
    Then a column built over a content-carrying attribute key is gated exactly as that policy classifies it
    And no ungated column is built over a content-carrying key
    And a caller whose permissions are unresolved has every gated column withheld

  @unit
  Scenario: Tool-call content is gated by the tools category, not by input
    Given a project whose data privacy policy restricts only the tools content category
    When the LangWatchQL protections and gates are derived for a caller outside that audience
    Then the caller holds the input and output gates but not the tools gate
    And a column carrying tool-call content is withheld while captured input stays readable
    And a function or column that mixes tool calls with other content is withheld until tool calls are visible
    And a trace correction's patch is withheld until input, output and tool calls are all visible
    And the trace reads behind app functions are told every content category, tool calls included
    And a caller whose protections name no content categories holds the tools gate, as span reads do
    And a protections read that fails names the tools category hidden
    And system instructions stay on the input gate

  @unit
  Scenario: A saved query's background run is not held back by the tools category
    Given a project whose data privacy policy restricts only the tools content category
    When a saved alert, automation or online evaluation runs its query in the background
    Then a column or function that carries tool calls executes, and its trace reads show them
    And the same statement is refused when a member, an API key or an Instant Eval run sends it
    And it is refused when it is described, as a save or a preview does
    And a project that restricts input or output still refuses the background run

  @unit
  Scenario: A pre-aggregated view declares that its rows merge rather than supersede
    Given the LangWatchQL analytics schema catalog
    When a view whose source aggregates is inspected
    Then it declares every key its rows merge on
    And it declares no version column, because no version supersedes another
    And a view whose source keeps versions still declares the column that picks the survivor

  @unit
  Scenario: The analytics-optimised views expose no captured content
    Given the LangWatchQL analytics schema catalog
    When the views built over the analytics projections are inspected
    Then none of them exposes a content-gated column
    And every attribute map any view exposes has the content keys filtered out

  @unit
  Scenario: A pre-aggregated view advertises its whole bucket key as its join keys
    Given the LangWatchQL analytics schema catalog
    When a view whose rows are pre-aggregated buckets is inspected
    Then every column of its bucket key is advertised as a join key
    And a view whose rows are records may still advertise a key it is not unique on

  @unit
  Scenario: A summed measure reads the column it is named after
    Given the LangWatchQL analytics schema catalog
    When a pre-aggregated measure is inspected
    Then it reads the column it is named after
    And it is read back as the numeric type the schema publishes for it
    And it cannot carry SQL of its own that says otherwise

  @unit
  Scenario: A view whose sort key moves declares the strategy that deduplicates it
    Given the LangWatchQL analytics schema catalog
    When a view whose source sorts by a column its write path moves is inspected
    Then it declares that one row is one record rather than one sort key
    And a view that declares a grain narrower than its engine's key declares a strategy that can deliver it
    And the views whose sort keys hold still keep the shipped default, read their latest version in order without FINAL, read rows written once as written, or settle retraction pairs without FINAL

  @integration
  Scenario: A pre-aggregated view returns one merged row per bucket
    Given a rollup table holding two partial rows for the same bucket
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads that bucket through the LangWatchQL view
    Then one row is returned
    And every measure is the sum of its own column's partial rows

  @integration
  Scenario: A view whose sort key moves is deduplicated by its own identity
    Given a fact table holding two versions of one record under two different sort keys
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads that record through the LangWatchQL view
    Then one row is returned
    And it carries the newer version's values

  @integration
  Scenario: Every LangWatchQL view's dedup declaration matches the table it reads
    Given the shipped ClickHouse migrations applied to the test server
    When each LangWatchQL view's declared keys are compared with its source table
    Then the declared keys are the columns that table sorts by
    And the declared merge behaviour is the engine that table uses

  @integration
  Scenario: The catalog's declared columns match the tables the views read
    Given the shipped ClickHouse migrations applied to the test server
    When the LangWatchQL schema catalog is compared with the created tables and views
    Then every column the catalog declares exists with the type it declares

  @integration
  Scenario: Every LangWatchQL view names the column that prunes its partitions
    Given the shipped ClickHouse migrations applied to the test server
    When each LangWatchQL view's advertised time column is compared with its source table's partitioning
    Then the advertised column is the one the table partitions by

  @integration
  Scenario: A LangWatchQL view returns only the calling tenant's rows
    Given the restricted identity carries tenant-a's valid key-hash context
    When it selects from each LangWatchQL view
    Then every returned row belongs to tenant-a
    And no row of tenant-b is returned

  @integration
  Scenario: A LangWatchQL view returns one row per logical record, the latest version
    Given a fact table holding two versions of the same record
    When the restricted identity selects that record through the LangWatchQL view
    Then one row is returned
    And it carries the newer version's values

  @integration
  Scenario: A plain span_metrics read counts a residual duplicate span
    Given span_analytics holds two copies of one span, a residual duplicate ADR-034 accepts
    When the restricted identity selects that span through the span_metrics view
    Then both copies are returned, because a plain read does not deduplicate

  @integration
  Scenario: A column no LangWatchQL view exposes is unreachable, not merely unselected
    Given the restricted identity carries tenant-a's valid key-hash context
    When it references a column outside the LangWatchQL schema catalog
    Then the query is rejected by the database
    And a column the catalog does expose reads normally

  @integration
  Scenario: Captured content is reachable only through the gated columns
    Given seeded traces and spans whose attributes carry captured content
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads the attribute maps a LangWatchQL view exposes
    Then no captured content is present in them
    And the same content is returned by the view's content-gated columns

  @integration
  Scenario: Reading the physical fact table directly is policed the same way
    Given the restricted identity carries tenant-a's valid key-hash context
    When it selects from the physical table a LangWatchQL view reads
    Then every returned row belongs to tenant-a

  @integration
  Scenario: Row policies leave the application's own reads untouched
    Given the LangWatchQL row policies applied to the fact tables
    When an administrative identity reads those tables
    Then rows of both tenants are returned

  @integration
  Scenario: A time predicate on a LangWatchQL view prunes partitions
    Given seeded fact rows spread across several weekly partitions
    And the restricted identity carries tenant-a's valid key-hash context
    When it selects from a LangWatchQL view with and without a predicate on the view's time column
    Then the filtered query reads substantially fewer rows than the unfiltered one

  # ---------------------------------------------------------------------------
  # Isolation proof, part 2: PG-resident data via named-collection
  # PostgreSQL-engine tables (bound in this PR — real PostgreSQL container)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A PG-resident table is readable through ClickHouse only within the caller's tenant rows
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries tenant-a's valid key-hash context
    When it selects from the mapped table
    Then every returned row belongs to tenant-a
    And no row of tenant-b is returned

  @integration
  Scenario: Garbage key context yields zero rows from a PG-engine mapped table
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries a key-hash context matching no key-map entry
    When it selects from the mapped table
    Then zero rows are returned

  @integration
  Scenario: Empty key context yields zero rows from a PG-engine mapped table
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries an empty key-hash context
    When it selects from the mapped table
    Then zero rows are returned

  @integration
  Scenario: A column the approved view excludes is unreachable through the mapping
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the approved view omits a sensitive column
    When the restricted identity references that column
    Then the query fails, because the column is unreachable rather than merely unselected

  @integration
  Scenario: The row-policy predicate is not pushed down to PostgreSQL
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries a key-hash context matching no key-map entry
    When it selects from the mapped table
    Then zero rows are returned
    And the statement PostgreSQL received carries no tenant predicate
    And PostgreSQL was asked to scan the whole approved view

  @integration
  Scenario: A predicate in the submitted SQL is pushed down to PostgreSQL
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries tenant-a's valid key-hash context
    When its SQL carries a predicate on the mapped table
    Then the statement PostgreSQL received carries that predicate

  @integration
  Scenario: Row policy on a PG-engine mapped table holds under CTE, UNION, JOIN, and subquery shapes
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries tenant-a's valid key-hash context
    When it queries the mapped table through CTE, UNION ALL, JOIN, and subquery shapes
    Then no shape leaks a tenant-b row from the mapped table

  @integration
  Scenario: Every PostgreSQL-resident view in the catalog is tenant-scoped
    Given the PostgreSQL-resident half of the LangWatchQL catalog is mapped into ClickHouse
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads each mapped view in turn
    Then every view returns the caller's tenant rows and no other tenant's

  @integration
  Scenario: The LangWatchQL view sends a tenant predicate PostgreSQL can use
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads the LangWatchQL view over the mapped table
    Then the statement PostgreSQL received carries a predicate naming the caller's tenant
    And it names no other tenant and carries no API key

  @integration
  Scenario: The LangWatchQL view bounds what PostgreSQL reads to the caller's tenant
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    When the same question is asked of the mapped table and of the LangWatchQL view over it
    Then PostgreSQL reads fewer rows for the LangWatchQL view than for the mapped table
    And a key-hash context matching no key-map entry makes PostgreSQL read nothing

  @integration
  Scenario: A wrong tenant predicate costs a wrong read and never a wrong answer
    Given a LangWatchQL view whose tenant predicate names a tenant other than the caller's
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads that view
    Then the statement PostgreSQL received carries the foreign tenant's predicate
    And PostgreSQL read those foreign rows
    And the caller receives zero rows, because the row policy decides the answer

  @integration
  Scenario: A group project reads every member through a PostgreSQL-resident view
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries the key hashes of tenant-a and tenant-b
    When it reads the LangWatchQL view over the mapped table
    Then it receives every row of tenant-a and every row of tenant-b
    And the statement PostgreSQL received bounds the read to the range spanning both tenants

  @integration
  Scenario: A duplicate key-map row does not break a PostgreSQL-resident read
    Given the key map holds two rows carrying the caller's key hash
    And the restricted identity carries tenant-a's valid key-hash context
    When it reads a PostgreSQL-resident LangWatchQL view
    Then it receives its own tenant's rows
    And the read is not rejected for returning more than one tenant

  @integration
  Scenario: The dedicated PG role is bounded by a statement timeout and a connection cap
    Given the dedicated PostgreSQL role the named collection connects as
    When its statement timeout and connection limit are read back from the server
    Then both are set, and a query that outruns the timeout is cancelled

  @integration
  Scenario: The restricted identity cannot write through a PG-engine mapped table
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    And the restricted identity carries tenant-a's valid key-hash context
    When it attempts to INSERT into the mapped table
    Then the attempt is rejected by the database

  @integration
  Scenario: The dedicated PG role is read-only at the PostgreSQL layer
    Given the named collection connects as the dedicated PG role
    When a write is attempted on PostgreSQL as that role
    Then PostgreSQL rejects the write
    And the role can select only from the explicitly approved views

  @unit
  Scenario: Every approved view is named under the prefix the reader's grants match
    Given the reader role's SELECT grants are provisioned by matching approved view names against the lwql_ prefix
    When the approved views the catalog declares are read
    Then every one of them is named under that prefix
    And every view statement the provisioner emits creates a view under that prefix
    And a view named outside it would be created without a grant, and so read as empty rather than fail

  @unit
  Scenario: The operator opt-out skips LangWatchQL provisioning in the boot chain
    Given the deploy sets SKIP_LWQL_PROVISION to true
    When the boot chain runs the lwql-provision task
    Then the task provisions nothing and reads no project rows
    And the boot chain continues to the process it was going to start

  @integration
  Scenario: PG connection credentials are not exposed to the restricted identity
    Given a PG-resident table is mapped into ClickHouse through the server-side named collection
    When the restricted identity inspects the mapped table's definition and the server's named collections
    Then no PostgreSQL credential is revealed

  # ---------------------------------------------------------------------------
  # Public API (bound in this PR — the shipped REST endpoint)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Authenticated client discovers its LangWatchQL schema scoped to its own permissions
    Given an authenticated API client
    When it calls the schema discovery endpoint
    Then it receives the LangWatchQL analytics views with descriptions, types, units, grain, freshness, allowed joins, content restrictions, and example SQL
    And views outside its permissions are absent

  @integration
  Scenario: The schema endpoint names which permission unlocks each gated column
    Given an authenticated API client without every content permission
    When it calls the schema discovery endpoint
    Then a column it may not read is still listed, marked unavailable
    And the column names the permission kinds that would unlock it, rather than a bare refusal
    And a caller holding every permission is refused no column

  @integration
  Scenario: Client executes native ClickHouse SQL through the documented REST endpoint
    Given an authenticated API client
    When it submits native ClickHouse SQL using joins, window functions, comparisons, percentiles, aliases, math, CTEs, and subqueries
    Then the query executes and returns tabular results

  @regression @integration
  Scenario: A Langy session key runs a LangWatchQL query and reads its schema and reference
    Given an API key that Langy minted for a chat session, scoped to one project
    When it runs a LangWatchQL query
    And it calls the schema discovery endpoint
    And it calls the query reference endpoint
    Then each call answers 200
    And the query reaches the database with the key's own reach

  @regression @integration
  Scenario: An organization key whose credential carries no Langy flag still runs a query
    Given an organization API key whose resolved credential names no Langy session flag
    When it runs a LangWatchQL query
    Then the query answers 200
    And the query reaches the database with the key's own reach

  @regression @unit
  Scenario: A project-bound access token runs a LangWatchQL query as its person
    Given a person's project-bound access token, the hosted MCP's OAuth sign-in
    When the key door hands it to the query surface
    Then it is accepted as that person, not refused as an invalid credential
    And its run, schema and reference are judged by that person's analytics:view on the bound project

  @regression @unit
  Scenario: A project-bound access token reads only the project it is bound to
    Given a person's access token bound to one project of an organization with several
    When it runs over every project it can read, or names another project
    Then its scope is the bound project alone
    And a run naming another project is refused as not found

  @integration
  Scenario: Results carry typed columns, rows, execution statistics, and diagnostics
    Given an authenticated API client
    When it executes a LangWatchQL query
    Then the response contains typed columns, rows, execution statistics, and structured diagnostics

  @integration
  Scenario: Parameterized queries re-run deterministically through the REST API
    Given an authenticated API client
    When it re-submits the same parameterized query with the same bound parameters
    Then the result is identical across runs over unchanged data

  @integration
  Scenario: A query naming a column that does not exist is refused with the column named
    Given an authenticated API client
    When it submits a query selecting a column no view carries
    Then the query is refused with error code lwql_unknown_identifier at HTTP 400
    And the response names the column the server could not resolve
    And the fault is the caller's, and the remediation tells them to check the name against the view's columns
    And no part of the server's own refusal text reaches the caller, because it echoes the submitted query

  @unit
  Scenario: A query the database rejects as written is refused as the caller's fault
    Given a query the static validator accepts, such as an aggregate function inside WHERE
    When the server refuses it as malformed or mis-typed, such as ILLEGAL_AGGREGATION or SYNTAX_ERROR
    Then the query is refused with error code lwql_invalid_query at HTTP 400, never a 500
    And the fault is the caller's
    And the server's own refusal text does not reach the caller, because it echoes the submitted query

  @unit
  Scenario: A refusal that describes the deployment is not reported as an invalid query
    Given a query the server refuses because an object is missing or a grant is incomplete
    When the executor maps the refusal
    Then the code is the deployment's, not lwql_invalid_query

  @unit
  Scenario: A parameter value that does not fit its declared type is refused with the parameter named
    Given a query declaring {start:DateTime64(3)}
    When the request binds start to a value the server cannot read as that type, such as "last tuesday"
    Then the query is refused with error code lwql_parameter_invalid at HTTP 400, a customer fault
    And the refusal names the parameter and nothing else from the server's message

  @unit
  Scenario: An ISO instant bound to a date-time parameter is sent as the same moment the server can read
    Given a query declaring {start:DateTime64(3, 'UTC')} and {day:DateTime}
    When the request binds start to "2026-11-01T00:00:00Z" and day to "2026-11-01T02:00:00+02:00"
    Then the server receives each as Unix seconds for that moment, start with its fraction and day whole
    And a value that is not an ISO instant with an offset is sent exactly as the caller bound it

  @unit
  Scenario: Placeholder text inside a string literal or comment does not change a bound value
    Given a query declaring {s:String} that also holds the text {s:DateTime} in a string literal and in a comment
    When the request binds s to "2026-11-01T00:00:00Z"
    Then the server receives s exactly as the caller bound it

  @unit
  Scenario: A missing column passed to a function is named in the refusal
    Given a query that passes a column no view carries to a function, as in arrayJoin(Labels)
    When the server refuses it as an unknown expression or function identifier
    Then the refusal names that column

  @integration
  Scenario: A parameterized query missing a bound value is refused before execution
    Given an authenticated API client
    When it submits a parameterized query without a value for one of its parameters
    Then the query is refused with error code lwql_parameter_missing at HTTP 400
    And the response names every parameter the SQL declares that the request left unset
    And the fault is the caller's, and the remediation tells them to send a value for each declared parameter
    And the query never reaches the database

  # ---------------------------------------------------------------------------
  # Answerable-question coverage (bound in this PR — the shipped endpoint,
  # Testcontainers ClickHouse carrying the shipped migrations and views)
  # Each case is fixture-backed with at least two tenants, only the
  # authenticated tenant contributing, asserted through the public gateway.
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Latency percentiles by model in time buckets
    Given seeded traces for two tenants
    When the client asks for p50, p95, and p99 latency by model in time buckets
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Error rate versus the previous equivalent period
    Given seeded traces for two tenants spanning two periods
    When the client compares error rate against the previous equivalent period
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Rolling windows over trace metrics
    Given seeded traces for two tenants
    When the client computes a one-hour rolling error rate
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Cost by project, model, and prompt version
    Given seeded traces carrying cost, model and prompt version for two tenants
    When the client aggregates cost by project, model, and prompt version
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Cost attributed to dimension names rather than identifiers
    Given seeded generations and dimension data for two tenants
    When the client aggregates cost by project, model, and prompt-version names through dimension joins
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Token and cost outliers
    Given seeded traces with token and cost rollups for two tenants
    When the client asks for token and cost outliers
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Evaluation score distributions and pass rates by model and prompt version
    Given seeded evaluations for two tenants
    When the client asks for score distributions and pass rates by model and prompt version
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Annotation-versus-evaluation agreement
    Given seeded annotations and evaluations for two tenants
    When the client asks how often human thumbs agree with evaluator pass results
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Traces containing operation A then operation B
    Given seeded traces with ordered spans for two tenants
    When the client asks for traces where operation A precedes operation B
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Time between two events in a trace
    Given seeded traces with ordered spans for two tenants
    When the client asks for the elapsed time between two named events per trace
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: First failure and first retry per trace
    Given seeded traces with failures and retries for two tenants
    When the client asks for the first failure and first retry per trace
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Run comparisons across simulation batches
    Given seeded simulation runs for two tenants across two batches
    When the client compares verdict and duration metrics across those batches
    Then typed results answer the question from the authenticated tenant's data only

  # @unimplemented — https://github.com/langwatch/langwatch/issues/7334. The
  # PostgreSQL-resident view that bound this was removed in #7194: its
  # declared grain named a run id `BatchEvaluation` does not have, and its base
  # relation is written only by the legacy evaluate route, so it answered this
  # from a subset while the real experiment runs live in ClickHouse. Rebinds
  # against a ClickHouse-resident view.
  @unimplemented
  Scenario: Experiment run comparisons
    Given seeded experiment runs for two tenants
    When the client compares metrics across experiment runs
    Then typed results answer the question from the authenticated tenant's data only

  @integration
  Scenario: Fanout warning on a trace-to-span join
    Given seeded traces and spans for two tenants
    When the client aggregates at trace grain after joining spans
    Then the response carries a POSSIBLE_FANOUT diagnostic naming the affected columns with evidence

  # ---------------------------------------------------------------------------
  # Tenant isolation and authorization at the gateway (bound in this PR — the
  # shipped REST endpoint)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Tenant scope derives exclusively from authenticated server context
    Given an authenticated API client
    When it attempts to supply, override, inspect, or widen tenant scope via SQL text or request parameters
    Then the attempt is rejected or ignored and only the authenticated tenant's data is reachable

  @integration
  Scenario: Content-gated fields are refused in every expression position
    Given an authenticated API client without content permissions
    When it references a content-gated field in projection, filter, group, order, having, join, window, or subquery position, or uses a wildcard or COLUMNS() matcher that would resolve to one, in any of those positions or inside a function
    Then the query is rejected with error code lwql_not_permitted at HTTP 400
    And a named-field refusal names the GATED_COLUMN rule, so the caller learns which field to drop
    And a column-set refusal names the WILDCARD_NOT_ALLOWED rule
    And the fault is the caller's, and the remediation points them at the fields the schema endpoint lists for their key
    And the gated-field set matches the canonical visibility policy

  @integration
  Scenario: A view withheld from a caller cannot be named in a query
    Given an authenticated API client whose permissions withhold a whole view
    When it names that view in a query
    Then the query is rejected before it reaches the database
    And a caller holding the permission reads the same view normally

  # ---------------------------------------------------------------------------
  # Read-only, exfiltration, and fail-closed behavior at the gateway
  # (bound in this PR except the @unimplemented fail-closed wiring; the
  # database-identity half is bound above)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: External and table-function access is blocked by AST policy before reaching the database
    Given an authenticated API client
    When it submits SQL using postgresql, url, s3, remote, or any table function
    Then the gateway rejects the query by AST policy with error code lwql_not_permitted at HTTP 400
    And every refusal names the TABLE_FUNCTION rule, which a rejection by the database could not produce
    And the fault is the caller's, and the remediation tells them to read only the views the schema endpoint lists

  @unit
  Scenario: Only the functions a LangWatchQL question needs can be called
    Given the LangWatchQL analytics SQL policy
    When a query calls a function outside the set the LangWatchQL questions need
    Then the query is refused before it reaches the database
    And the refusal names the FUNCTION_NOT_ALLOWED rule and the function it refused, so the caller knows what to change
    And the boundary carries it as error code lwql_not_permitted, a caller fault
    And the functions those questions are written in are accepted

  @unit @integration
  Scenario: A set membership test names its set with a subquery
    Given the LangWatchQL analytics SQL policy
    When a query tests membership with IN, NOT IN, GLOBAL IN or GLOBAL NOT IN, or the in, notIn, globalIn or globalNotIn functions
    And it writes the set as a plain name: a view, a table, a column, a FROM alias or a WITH name, quoted, qualified, in parentheses or wrapped in a function
    Then the query is refused before it reaches the database
    And the refusal names the IN_TABLE_OPERAND rule and tells the caller to write rows of a view as a subquery, x IN (SELECT ... FROM view), a list of values inline or as a bound parameter, a list holding a column as (x = column OR x = 'b'), and a test of an array column as has(column, x)
    And a set written as a subquery, a literal, a tuple or array of literals, a function named in LWQL_ALLOWED_FUNCTION_NAMES over literals, value parameters, subqueries and lambdas only or a query parameter bound to a value is accepted
    And an Identifier-typed query parameter such as {t:Identifier}, and a WITH alias of a literal array, are refused as plain names
    And a set test the restricted identity runs over a LangWatchQL table matches only its own tenant's rows

  @unit
  Scenario: A WITH name is matched exactly as written
    Given the LangWatchQL analytics SQL policy
    When a query declares a WITH name
    Then only a reference written exactly like the WITH name is matched to it
    And every other table reference is checked against the caller's views
    And a windowed read still refuses a WITH name spelt like a view in any letter case
    And a bounded read of a view is still sent to its floored twin

  @integration
  Scenario: Query database credentials never reach the caller
    Given an authenticated API client
    When any LangWatchQL query succeeds or fails
    Then no response or error ever contains database credentials, server settings, physical internal table names, or another tenant's existence

  # @unimplemented: fail-closed wiring lands with the query endpoint PR of #6480.
  @integration @unimplemented
  Scenario: Missing parser, restricted identity, or row policy fails closed
    Given the parser, the restricted identity, or the row-policy setup is unavailable
    When a client submits a LangWatchQL query
    Then the query is rejected rather than executed with weaker guarantees

  # ---------------------------------------------------------------------------
  # Organizations with a private ClickHouse (issue #9248). The placement gate
  # (specs/lwql/isolation.feature) admits a routed organization only where its
  # own server is provisioned, probed as that organization's derived reader. The
  # upgrade creates the database, app functions, views and engine tables on
  # each server, signing in as the route URL's admin; the reader, its profile,
  # grants and row policies come from a users.d file the render task writes
  # (rendered mode, the default) or from statements (sql mode), the same mode
  # as the shared run. Queries use only the reader.
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A LangWatchQL query for an organization with a private ClickHouse runs on that ClickHouse as the organization's derived reader
    Given an organization whose projects are routed to its own ClickHouse by a URL carrying that server's admin user and password
    When a LangWatchQL query reads that organization's projects
    Then it runs on the route's server and database
    And it connects as the reader derived from the key pepper and the organization id
    And it never connects with the user or password in the route URL, nor with the shared LangWatchQL user or password
    And a query for an organization without a private ClickHouse still runs on the shared ClickHouse as the LangWatchQL identity
    And a run for an organisation whose key map is pushed carries the key-map check and organisation-bound hashes, while a postgres-mode run carries neither

  @unit
  Scenario: A private route with no key pepper to derive a reader from is refused
    Given an organization routed to its own ClickHouse
    And this deployment has no key pepper and no reader password of that organization's own
    When a LangWatchQL query reads that organization's projects
    Then the query layer refuses it with error code lwql_unavailable before any client is built for that route
    And neither the route URL's login nor the shared LangWatchQL user and password is sent to the route's server

  @unit
  Scenario: Two organizations never share a derived reader
    Given two organizations with private ClickHouses
    When their readers are derived
    Then each reader has a different lower-case login name and a different password
    And the same organization always derives the same reader

  # A private instance's own reader password (ADR-200): the platform keeps it, the instance's
  # server gets only its sha256, so no platform secret, nor anything derived from one, reaches it.
  @unit
  Scenario: A private ClickHouse's reader signs in with the instance's own password where one is set
    Given LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id> holds a password for an organization routed to its own ClickHouse
    When a LangWatchQL query reads that organization's projects, or the upgrade provisions its server
    Then the reader signs in and is provisioned with that password, whether or not a key pepper is set
    And its login name is still the one derived from the organization id
    And no password derived from the key pepper is used for that organization

  @unit
  Scenario: Without its own password a private reader falls back to the key pepper and warns
    Given an organization routed to its own ClickHouse with no LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id>
    And a key pepper is set
    When the upgrade provisions its server, or the render task renders its reader
    Then the reader's password is derived from the key pepper and the organization id, as before
    And a warning names the organization and the variable to set, never a password

  @unit
  Scenario: A blank or doubled private reader password is refused, never derived
    Given an organization's LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id> is empty or holds only whitespace, or two such variables name it
    And the empty value may come from the environment or the .env file the secrets chain reads
    When a LangWatchQL query reads its projects, the upgrade provisions its server, or the render task renders its reader
    Then the organization gets no reader: its queries are refused, its server is not converged and the render fails naming the variable
    And no password derived from the key pepper stands in for it

  @unit
  Scenario: A short or shared private reader password is refused, never derived
    Given an organization's LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id> holds fewer than 32 characters once trimmed, or the same value as another organization's
    When its reader password is read
    Then each such organization is refused as a blank one is, naming its variable
    And no password derived from the key pepper stands in for it

  @unit
  Scenario: A private reader password variable naming no organization is ignored
    Given a LWQL_PRIVATE_READER_PASSWORD__ variable with no organization id after its last "__", or one starting with "_"
    When the reader passwords are read
    Then it gives no organization a password and refuses none

  @unit
  Scenario: The upgrade reads the app reader and writer URLs through the secrets chain
    Given the app reader's and writer's URLs, or their private routes, held only in the secrets chain
    When the upgrade task resolves its environment
    Then it lays each over the environment, as the api and worker read them, before it plans the reader walk

  @unit
  Scenario: The upgrade and render tasks read private reader passwords through the secrets chain
    Given LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id> is held by a source the secrets chain reads, such as the workspace .env file, and not by the task's environment
    When the upgrade provisions that organization's server, or the render task renders its reader
    Then the reader uses that password, as the api's does
    And a blank value the task's environment carries is still refused

  @unit
  Scenario: Each private ClickHouse is provisioned with its own derived reader
    Given a deployment with a private ClickHouse route for an organization
    When the upgrade provisions LangWatchQL
    Then the LangWatchQL views are created on that server, in the route's database, and in sql mode the reader's profile, grants and row policies too
    And the reader is the organization's derived reader, with the tenant setting the router sends
    And the PostgreSQL statements run once, not once per private server

  @unit
  Scenario: Provisioning never creates, replaces or alters the route URL's own user
    Given a private ClickHouse route whose URL carries an admin user
    When the upgrade provisions LangWatchQL on it
    Then no statement creates, replaces, alters or grants for the route URL's user
    And that user's password is never written into a statement

  @unit
  Scenario: A second organization on a private database claimed in the same run is refused and warned
    Given two organizations whose routes in one run name the same server and database
    When the upgrade provisions LangWatchQL
    Then that database is converged once, for the first organization in code-point id order
    And the other is refused with a warning naming it, and its queries stay refused

  @unit
  Scenario: A private route naming a shared server's origin is refused and warned
    Given an organization whose route names the origin of the shared ClickHouse or of its LangWatchQL connection, whatever the database
    When the upgrade provisions LangWatchQL
    Then nothing is converged for it and a warning names the organization

  @unit
  Scenario: A private ClickHouse that cannot be provisioned warns and leaves the rest running
    Given a private ClickHouse whose admin lacks a grant the setup needs
    When the upgrade provisions LangWatchQL
    Then a warning names the organization and the reason, with the route URL and passwords redacted
    And the shared ClickHouse and every other private ClickHouse are still provisioned
    And the upgrade does not fail on that target, so its queries stay refused

  @unit
  Scenario: Private provisioning is skipped without a key pepper
    Given a deployment with a private ClickHouse route and no key pepper
    When the upgrade provisions LangWatchQL
    Then no private server is touched and a warning says why
    And the organization's queries stay refused

  @unit
  Scenario: A private ClickHouse binds its views to its own lwql_postgres and never carries the shared Postgres password
    Given a private ClickHouse whose config mounts a lwql_postgres named collection holding that customer's own PostgreSQL login
    When the upgrade provisions LangWatchQL on it
    Then every PostgreSQL-backed engine table binds to that lwql_postgres collection
    And no statement creates or alters a named collection
    And no statement contains the shared PostgreSQL reader password

  @unit
  Scenario: In rendered mode a private ClickHouse gets its views and engine tables but no access entity
    Given the shared run's access model is rendered, as it is with LWQL_ACCESS_MODEL_MODE unset
    And a private ClickHouse of two replicas on local access storage, whose admin cannot manage access, that mounts lwql_postgres
    And its source database uses the Replicated engine, so a plain CREATE reaches every replica
    When the upgrade provisions LangWatchQL on it
    Then no statement creates a user, settings profile, row policy or grant
    And the sql-mode cluster guard is not asked, so the replicas do not refuse it
    And the key map and every PostgreSQL-backed engine table bind to lwql_postgres, and the views are created

  @unit
  Scenario: In rendered mode a private ClickHouse of several hosts whose database is not Replicated is not converged
    Given the shared run's access model is rendered
    And a private ClickHouse of more than one host whose source database does not use the Replicated engine
    When the upgrade provisions LangWatchQL on it
    Then no statement runs, since a plain CREATE would reach one host only
    And a warning names the organization, the database and its engine, and the organization's queries stay refused

  @unit
  Scenario: In rendered mode a private ClickHouse holding a SQL-created reader is not converged
    Given the shared run's access model is rendered
    And a private ClickHouse whose access storage already holds the organization's reader created by an earlier sql-mode upgrade
    When the upgrade provisions LangWatchQL on it
    Then no statement runs, since rendered mode never updates that reader
    And any access store other than users_xml counts, whatever its name and wherever it is listed among the reader's entries
    And a warning names the reader and its storage, never a password, and says to drop it so the users.d file takes over

  @unit
  Scenario: A rendered private ClickHouse whose reader is not loaded yet says so, not that it is not isolated
    Given the shared run's access model is rendered
    And a private ClickHouse provisioned without error that does not hold the organization's reader yet
    When the post-provisioning check reads the server
    Then a warning says the reader is not loaded yet and the organization's queries stay refused until the users.d file is mounted
    And no warning says its queries are not isolated

  @unit
  Scenario: In sql mode a private ClickHouse keeps the SQL access entities and the cluster guard
    Given the shared run's access model is sql
    When the upgrade provisions LangWatchQL on a private ClickHouse
    Then a server of several replicas without replicated access storage is refused before any statement runs
    And a single-host server gets the reader, its profile, row policies and grants by statement

  @unit
  Scenario: The render task renders a private ClickHouse's reader as a users.d file, offline
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID names an organization and a key pepper is set
    And LWQL_RENDER_PRIVATE_DATABASE names the private database, or is unset for langwatch
    When lwql-render-access-config runs with no ClickHouse or PostgreSQL connection
    Then it writes users.d/lwql-access.yaml under LWQL_RENDER_OUT_DIR and no named-collection file
    And the file is readable by its owner only, even where an earlier file had a broader mode
    And it is written to an owner-only file beside it and renamed into place, so it is never readable at a looser mode
    And the file holds the organization's derived reader, its settings profile and the sha256 of its password, never the password or the pepper
    And its profile, row policies and grants are exactly those the private sql path would create, over the private database, the key map being the project-keys engine table
    And every grant is a SELECT, with no POSTGRES or NAMED COLLECTION grant

  @unit
  Scenario: The private render target lists its unpoliced views from the image
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID names an organization and a key pepper is set
    When lwql-render-access-config runs
    Then it also writes lwql-unfiltered-views.txt at the root of LWQL_RENDER_OUT_DIR, owner-only
    And the file names, sorted and one per line, exactly the reader's grants that carry no row policy
    And the shared target writes no such file

  @unit
  Scenario: The unpoliced views list is pinned in a golden file
    Given the default view catalog
    When the unpoliced views file is rendered
    Then it equals the checked-in golden file, name for name
    And a new name, such as a new __floor twin, fails it until the golden file names it, as the deploy allow-list must before rollout

  @unit
  Scenario: The private render target fails by name without a key pepper
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID is set
    And none of API_KEY_PEPPER, CREDENTIALS_SECRET or NEXTAUTH_SECRET is set, nor a password hash or the organization's own password
    When lwql-render-access-config runs
    Then it fails naming those inputs and writes no file
    And with a later pepper in that chain set it derives the same reader the upgrade does

  @unit
  Scenario: A blank private organization id fails rather than render the shared target
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID is set but holds only whitespace
    When lwql-render-access-config runs
    Then it fails naming LWQL_RENDER_PRIVATE_ORGANIZATION_ID
    And it writes no file, so the shared PostgreSQL reader's password never reaches a private server's config

  @unit
  Scenario: The private render reads the key pepper through the upgrade's secrets chain
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID is set
    And the runner's secrets chain answers a key pepper
    When lwql-render-access-config runs
    Then the reader is derived from the chain's pepper, as the upgrade derives it, over any environment value
    And with no chain the environment's pepper is used

  @unit
  Scenario: The private render logs the reader and database it rendered, never a secret
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID is set with surrounding whitespace
    When lwql-render-access-config runs
    Then the reader is derived from the trimmed organization id
    And it logs the reader's login name and the database, never the password, its hash or the pepper

  @unit
  Scenario: The private render writes a given password hash and needs no key pepper
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID names an organization
    And LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256 holds the sha256 of its reader password as 64 lower-case hex characters
    And no key pepper is set
    When lwql-render-access-config runs
    Then users.d/lwql-access.yaml holds that hash as the organization's reader password_sha256_hex
    And with a key pepper or the organization's own password also set, the given hash still wins
    And the render with the organization's own password and no hash writes that password's sha256

  @unit
  Scenario: The private render refuses a malformed password hash
    Given LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256 is blank, is not 64 lower-case hex characters, or is set without LWQL_RENDER_PRIVATE_ORGANIZATION_ID
    When lwql-render-access-config runs
    Then it fails naming LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256 and writes no file
    And it never falls back to the key pepper or to the shared target

  @unit
  Scenario: A given password hash never stands in for a refused private reader password
    Given LWQL_RENDER_PRIVATE_ORGANIZATION_ID names an organization and LWQL_RENDER_PRIVATE_READER_PASSWORD_SHA256 holds a well-formed hash
    And that organization's LWQL_PRIVATE_READER_PASSWORD__<label>__<organization id> is refused: empty, blank, short or shared, or two such variables name it
    When lwql-render-access-config runs
    Then it fails naming the refused variable and writes no file
    And the given hash does not stand in for it, as the api and the upgrade refuse that organization too

  @unit
  Scenario: A private ClickHouse whose rendered reader is not loaded yet stays refused as not provisioned
    Given a private ClickHouse whose views were provisioned but whose users.d does not hold the organization's reader yet
    When the placement gate probes it as that reader
    Then the server's refusal of the login is read as LangWatchQL not set up there
    And the probe answers not provisioned, so the organization's queries are refused with error code lwql_not_provisioned

  @unit
  Scenario: A private ClickHouse without lwql_postgres is left unprovisioned and warns
    Given a private ClickHouse in postgres mode (its LWQL_PRIVATE_KEY_MAP__ variable unset or "postgres") that holds no lwql_postgres named collection
    When the upgrade provisions LangWatchQL on it
    Then no statement runs on that server and a warning says the collection is absent
    And the organization's queries stay refused
    And a pushed organisation's server needs no lwql_postgres and is provisioned without it

  @unit
  Scenario: The Postgres scoped schema carries a row-scoped copy of each project's key capability
    Given the scoped-reader group exists
    When the upgrade writes the scoped copies
    Then lwql_scoped holds a security_barrier view of the project ids and the lower-hex sha256 of each lwqlKey
    And it shows a row only to a login in the owning organization's lwql_org role, like the other copies
    And the scoped reader group is granted SELECT on it only after the scoped-view check

  @unit
  Scenario: A private ClickHouse reads its key map from Postgres through lwql_postgres
    Given a private ClickHouse in postgres mode that mounts lwql_postgres
    When the upgrade provisions LangWatchQL on it
    Then its key map is a PostgreSQL-engine table over the scoped project keys, bound to lwql_postgres
    And no local key-map table is created and every row policy reads that engine table
    And no statement gives the server a key row, so the engine table is its only source
    And a pushed organisation's key map is instead a local MergeTree-family table

  @unit
  Scenario: No provisioning statement sent to a private ClickHouse carries a capability
    Given the plan for a private ClickHouse in postgres mode
    When its statements are rendered
    Then none inserts a row and none carries a key hash or a tenant capability value, only the reader's own password hash
    And a pushed organisation's provisioning plan carries none either: its key rows come only from the worker's push, under its own scenarios

  @unit
  Scenario: The shared ClickHouse keeps its local key-map table
    Given the plan for the shared ClickHouse
    When its statements are rendered
    Then it still creates the local key-map table and the row policies read it

  @unit
  Scenario: A private ClickHouse is provisioned after the shared one, and PostgreSQL runs once
    Given routes for two organizations on their own ClickHouse servers
    When the provisioning task runs
    Then the shared server converges first, and the private step runs once with both routes
    And no private server's converge runs a PostgreSQL statement

  @unit
  Scenario: Private provisioning waits for the shared converge and is skipped when it fails
    Given the shared server's converge did not complete
    When the provisioning task runs
    Then no private server is touched and one warning says why

  @unit
  Scenario: A malformed private route variable warns and never fails the upgrade
    Given the ClickHouse route variables cannot be read
    When the provisioning task runs
    Then it warns without the route text, skips the private servers and the upgrade completes

  @unit
  Scenario: A private ClickHouse that hides its named-collection list is proven by a read through the collection
    Given a private ClickHouse whose named-collection list is empty because show_named_collections is 0
    And a read through the lwql_postgres collection succeeds
    When the private converge runs
    Then setup continues and the private statements run

  @unit
  Scenario: A failed read through the collection stops setup with the absent-collection error
    Given a private ClickHouse that hides its named-collection list
    And a read through the lwql_postgres collection fails
    When the private converge runs
    Then it stops with the absent-collection error carrying the read's error as its cause
    And no private statement runs
    And the warning names both causes, the collection is absent or PostgreSQL is unreachable or refusing the login

  @unit
  Scenario: The read goes through every replica of the widest cluster, under its discovered name
    Given a private ClickHouse whose host belongs to a cluster of more than one host
    And the cluster's name in system.clusters differs from the database name
    When the collection is read
    Then the read goes through every replica under the discovered cluster name

  @unit
  Scenario: A single-host private ClickHouse is read on that host
    Given a private ClickHouse whose widest cluster has one host or none
    When the collection is read
    Then the read runs on that host with no cluster name

  @unit
  Scenario: A private ClickHouse reporting more replicas than its widest cluster reaches is refused before any read
    Given a private ClickHouse that hides its named-collection list
    And system.replicas reports more replicas than the widest cluster holding this host reaches
    And that cluster has one host or none, or several hosts but fewer than the replicas
    When the private converge runs
    Then it stops with the unreachable-replicas error before any read through the collection
    And no private statement runs
    And the warning names the replica count and the hosts reached

  @unit
  Scenario: The project-keys copy is written and granted on every scoped converge
    Given the scoped-reader group exists
    When a full converge or a drift repair writes the scoped copies
    Then a full converge writes the project-keys copy after the group's grants
    And a repair writes it only when that copy is a gap

  @unit
  Scenario: A private ClickHouse with a source table not policed for the reader after provisioning warns
    Given a private ClickHouse provisioned without error
    And the server holds the organization's reader
    And a source table or the key map has no row policy for the organization's reader, or one applying to all or all but some
    When the post-provisioning check reads the server
    Then a warning names the tables and says its queries are not isolated

  @unit
  Scenario: A LangWatchQL query for an organization whose private route is missing is refused, never answered from the shared ClickHouse
    Given an organization recorded as keeping its data on its own ClickHouse
    And this deployment has no route to that ClickHouse
    When a LangWatchQL query reads that organization's projects
    Then a plain route error is refused with error code lwql_unavailable
    And the router's handled private_dataplane_unavailable passes through as the same error, its code, its 503 status and the variable it names (never its value) unchanged
    And no statement runs on the shared ClickHouse

  @unit
  Scenario: A LangWatchQL query spanning organizations is refused
    Given projects that belong to two organizations
    When one LangWatchQL query reads them together
    Then the query layer refuses it with error code lwql_unavailable before any statement runs
    And from REST with a project key the request gets 404 project_not_found earlier, so this refusal is not reached there

  @unit
  Scenario: A LangWatchQL query on a private ClickHouse without LangWatchQL set up is refused
    Given an organization whose private ClickHouse refuses the route's login or has no LangWatchQL views
    When a LangWatchQL query reads that organization's projects
    Then the query layer refuses it with error code lwql_unavailable, saying LangWatchQL is not set up on this organization's ClickHouse yet
    And the refusal names no URL, user or password

  @unit
  Scenario: A statement on a private route names the route's database, never the shared one
    Given an organization routed to its own ClickHouse, whose route names the database acme_db
    When a LangWatchQL query or pass reads that organization's projects
    Then unqualified table names resolve to acme_db
    And a statement naming acme_db runs, and it runs only on the route's server
    And a statement naming the shared database is refused with error code lwql_not_permitted before any statement runs
    And on an organization without a private ClickHouse a statement naming acme_db is refused the same way
    And the generated member-window and completeness statements name acme_db too

  @unit
  Scenario: A pass on a private route validates against the route's database and asks the route once
    Given an organization routed to its own ClickHouse
    When a pass runs a statement over that organization's project
    Then the statement is validated against the route's database
    And the route is asked once for the pass

  @unit
  Scenario: A private route's statement may not use FINAL or SAMPLE on a PostgreSQL-resident view
    Given an organization routed to its own ClickHouse
    When a query or a pass names a PostgreSQL-resident view qualified with the route's database and uses FINAL
    Then it is refused with error code lwql_table_modifier_unsupported before any statement runs

  @unit
  Scenario: A bad statement for an organization with no usable route gets the route refusal first
    Given an organization whose route is missing or broken
    When a LangWatchQL query reads that organization's projects with a statement the policy would refuse
    Then the query layer refuses it with the route's refusal, lwql_unavailable or private_dataplane_unavailable
    And no statement runs

  @unit
  Scenario: A deployment with no LangWatchQL identity judges the statement first
    Given this deployment has no LangWatchQL restricted identity
    When a LangWatchQL query is run with a statement the caller may not read
    Then the query layer refuses it with the policy's refusal, lwql_not_permitted
    And a statement the caller may read is refused with error code lwql_unavailable

  @unit
  Scenario: A save needs no route
    Given a statement is saved without being run
    When it is validated
    Then no route is asked
    And a statement naming the shared database saves, and is refused at run on a private organization
    And a statement naming a private route's database is refused at save

  @unit
  Scenario: A run validates against its route's database before anything is judged
    Given an organization routed to its own ClickHouse, whose route names the database acme_db
    When a run is validated at its start
    Then the route is asked once, and the statement is judged against acme_db
    And a statement naming the shared database is refused with error code lwql_not_permitted
    And a statement naming acme_db is accepted
    And an organization whose route is missing gets the route's refusal, not a statement refusal
    And an organization without a private ClickHouse is judged against the shared database as before

  @unit
  Scenario: A private route whose database is not a plain ClickHouse name is refused
    Given an organization routed to a URL whose path is not a plain lower-case identifier, carries SQL once decoded, names no database, names a reserved database such as system, or cannot be parsed at all
    When a LangWatchQL query reads that organization's projects
    Then the query layer refuses it with error code lwql_unavailable before any statement runs
    And the refusal names no part of the route URL
    And the reasons kept for operators carry no part of the route URL

  # ---------------------------------------------------------------------------
  # Resource safety (later PR of this issue — #6480)
  # ---------------------------------------------------------------------------

  # @unimplemented: resource governance lands with the executor PR of #6480.
  @integration @unimplemented
  Scenario: Database-enforced ceilings bound every resource dimension
    Given the LangWatchQL execution profile
    When queries approach time, memory, scan, join, aggregation, sort, temp-disk, AST-complexity, result-size, and per-tenant concurrency limits
    Then each ceiling is enforced by the database or gateway configuration

  # @unimplemented: resource governance lands with the executor PR of #6480.
  @integration @unimplemented
  Scenario: A pathological join is contained within its resource envelope
    Given an authenticated API client
    When it submits a pathological join
    Then the query is rejected or terminated within its resource envelope
    And other tenants' queries continue to execute

  # Bound (#8085): the row cap is applied to the statement itself (a default
  # LIMIT is appended, a too-high one refused as LIMIT_TOO_HIGH) and the byte
  # ceiling is a hard lwql_result_too_large error, so no partial result is ever
  # returned in place of the whole one.
  @integration
  Scenario: Overflow throws and never silently truncates
    Given an authenticated API client
    When a query exceeds any resource limit
    Then the client receives a machine-readable error
    And no unmarked partial result is returned

  # ---------------------------------------------------------------------------
  # Diagnostics (bound in this PR — advisory, never a refusal)
  # ---------------------------------------------------------------------------

  # The truncation diagnostic was removed with the truncated flag (#8085): a
  # result is never silently cut, so there is nothing for it to mark. A result
  # too large is refused outright — see "Overflow throws and never silently
  # truncates" above.

  @integration
  Scenario: Incomplete or misaligned comparison period diagnostic fires
    Given an authenticated API client
    When a query compares periods of unequal or incomplete coverage
    Then the response carries the comparison-period diagnostic

  @integration
  Scenario: Missing time buckets diagnostic fires
    Given an authenticated API client
    When a time-bucketed query has empty buckets in range
    Then the response carries the missing-time-buckets diagnostic

  @integration
  Scenario: An unbounded read is reported as covering the whole history
    Given an authenticated API client
    When it queries a view with no condition on the column that prunes its partitions
    Then the response carries the unbounded-time-range diagnostic naming that column
    And the same question with that condition carries no diagnostic

  @unit
  Scenario: Clean diagnostic status is documented as no known issue detected
    Given the diagnostics documentation
    When the clean status is described
    Then it reads as "no known issue detected" and never as proof of correctness

  # ---------------------------------------------------------------------------
  # Reaching PostgreSQL-resident data: decision end-state (later PR of this issue — #6480)
  # ---------------------------------------------------------------------------

  # @unimplemented: no mapped table has failed the measured bar, so there is no
  # projection fallback to exercise. The measurement itself is bound — see
  # "The LangWatchQL view bounds what PostgreSQL reads to the caller's tenant" —
  # and this stays unbound until a table's numbers actually trigger a fallback.
  @integration @unimplemented
  Scenario: A PG-resident table that fails the measured bar is served via projection instead
    Given per-table p95 latency and load-on-primary measurements recorded for each PG-resident table
    When a table fails the measured bar
    Then that table is served from a ClickHouse projection
    And the fallback is documented per table

  # @unimplemented: annotations ship PG-direct, and the LangWatchQL schema now has
  # exactly one annotation source. The second half is not done: the
  # `trace_summaries.AnnotationIds` column still backs the product's own
  # has-annotation filter, so it is neither removed nor widened. Removing it is
  # a product change beyond the LangWatchQL schema and lands with its own slice.
  @integration @unimplemented
  Scenario: Annotation data has exactly one source at ship time
    Given the shipped annotations mechanism
    When annotation data is queried through the LangWatchQL schema
    Then it comes from exactly one source
    And the partial AnnotationIds projection is either removed or widened, not left half-done

  # ---------------------------------------------------------------------------
  # Non-goals held as scope guards (bound in this PR)
  # ---------------------------------------------------------------------------

  @integration
  Scenario: No PostgreSQL native-SQL execution endpoint exists
    Given the public API surface
    When a client attempts to execute SQL against a PostgreSQL query endpoint
    Then no such endpoint exists

  @unit
  Scenario: No custom query language and no new BI platform dependency ships
    Given the application's dependency manifest and source tree
    When inspected for a custom query grammar, compiler, IR, or a Cube or Trino dependency
    Then none is present

  @integration
  Scenario: Submitted SQL is never automatically rewritten
    Given an authenticated API client
    When it submits a LangWatchQL query
    Then the SQL the database executes is the submitted statement, not a rewritten one
    And no UI or natural-language translation layer is involved

  @unit
  Scenario: The table-function and SSRF policy is captured as an ADR
    Given the repository's ADR index
    When the table-function and SSRF policy is looked up
    Then a dedicated ADR documents why user-supplied table functions remain blocked via AST and grants

  # --- Self-provisioning and cluster topology ---
  # Chart-managed ClickHouse self-provisioning (issue #7331)

  @e2e
  Scenario: A ClickHouse mode transition rolls the application automatically
    Given the chart is rendered with chart-managed ClickHouse at one replica and at three replicas
    Then the application pod template differs between the two renders

  # Issue #8258: the application always owns the LangWatchQL access model. There
  # is no self-provision switch and no rendered access model — every deployment,
  # chart-managed or external ClickHouse, hands the app only the two LWQL
  # passwords, and the app converges the whole model at boot.
  @e2e
  Scenario: The application self-provisions the LangWatchQL access model on every deployment
    Given the chart is rendered once with chart-managed ClickHouse and once with external ClickHouse
    Then both renders hand the application the two LangWatchQL passwords and no self-provision switch
    And neither render carries a rendered LangWatchQL access model for the ClickHouse server to own

  @e2e
  Scenario: A single-replica deployment provisions LangWatchQL unchanged
    Given the chart is installed with chart-managed ClickHouse at one replica
    Then the ClickHouse server starts
    And the restricted identity, its row policies and its named collection all exist

  @e2e @unimplemented
  Scenario: Clustered chart-managed ClickHouse provisions the full LangWatchQL access model
    Given the chart is installed with chart-managed ClickHouse at three replicas
    When the application boots
    Then the restricted identity, its settings profile, its grants, its row policies, its named collection and its engine tables all exist
    # Tracking issue #7387 — covering test coming in follow-up batch

  @integration
  Scenario: Provisioning does not alter the migrated database
    Given the ClickHouse migrations have created the application database
    When LangWatchQL provisioning runs
    Then the database engine is unchanged
    And provisioning against a database name that differs from the connection URL's is refused

  # P1 (#6635): every app pod runs the convergence at boot, and it is
  # destructive (CREATE USER OR REPLACE, replace the PostgreSQL-engine
  # tables, grants, row policies). Two pods running it at once race — one
  # recreating the restricted identity while another queries through it
  # mid-drop. A single global Postgres advisory lock gates entry so the
  # sequence runs one pod at a time; the convergence is idempotent, so the pod
  # that waits simply re-runs it.
  @integration
  Scenario: Concurrent self-provision runs are serialized by the advisory lock
    Given two pods run the LangWatchQL self-provision convergence at the same time
    Then the two locked bodies never overlap
    And one run finishes before the other starts

  # Issue #8258: the app owns the access model on every distribution, so the
  # connection is derived whenever the password is present — there is no
  # self-provision switch to read.
  @unit
  Scenario: Provisioning no longer reads a self-provision switch
    Given LWQL_CLICKHOUSE_PASSWORD and CLICKHOUSE_URL are set
    When the LangWatchQL connection is derived from the environment
    Then the restricted connection is returned

  # Issue #8258: where the ClickHouse server itself owns an LWQL entity in its
  # read-only config store (users.xml / config.xml), provisioning yields to it
  # and provisions the rest, rather than crashing the boot.
  @integration
  Scenario: A config-defined LangWatchQL entity is skipped, not fatal
    Given a ClickHouse whose users.d defines the langwatch_lwql user and lwql_restricted profile
    And whose config.d defines the lwql_postgres named collection
    When LangWatchQL provisioning runs against it
    Then each config-defined entity is logged as skipped at warn and provisioning does not fail
    And the LangWatchQL views and the config-defined restricted identity both exist afterwards

  @unit
  Scenario: A config-store readonly error on one statement does not abort the rest
    Given a statement list where one statement is rejected with a config-store read-only error
    When the config-store-tolerant runner executes the list
    Then that statement is skipped and reported while the remaining statements still run
    And a statement rejected for any other reason still aborts the run

  # Issue #8258: a 495 ACCESS_STORAGE_READONLY is tolerated only when the failing
  # statement targets an entity the config store actually owns (present in the
  # inventory). A BYO server whose whole access storage is read-only owns none of
  # the LWQL model, so its 495s must abort — not boot "ok" with an unprovisioned
  # access model.
  @unit
  Scenario: A read-only access storage for an entity the config store does not own fails provisioning
    Given a statement rejected with a config-store read-only error whose target entity is not in the config-store inventory
    When the config-store-tolerant runner executes the list
    Then the run aborts rather than skipping the statement
    And a read-only error whose target entity is in the inventory is skipped and the run continues

  # Issue #8258: a 495 is matched against the statement's OWN target — the entity
  # it creates or grants to — by kind AND name, not any inventoried name appearing
  # anywhere in the text. A row policy names the restricted user in its `TO`
  # clause, so a config-owned user must not excuse a read-only row policy: doing
  # so would skip a missing policy and boot without tenant isolation.
  @unit
  Scenario: A read-only access storage for a row policy is not excused by the config-owned user
    Given a row-policy statement rejected with a read-only error whose only inventoried match is the user named in its TO clause
    When the config-store-tolerant runner executes the list
    Then the run aborts rather than skipping the row policy
    And the same read-only error is skipped only once the row policy itself is in the inventory

  # Issue #8258: ClickHouse keys a row policy by short name AND its `ON db.table`
  # target, and two tables can share a bare short name. Inventorying and matching
  # on the short name alone would let a config-owned `x_tenant ON db.a` excuse a
  # read-only `x_tenant ON db.b`, booting table b with its GRANT applied but no
  # tenant policy — so the ON target is part of the identity that must match.
  @unit
  Scenario: A read-only access storage for a row policy on one table does not excuse the same short name on another table
    Given a read-only row-policy statement on one table whose only inventoried match is the same short name on a different table
    When the config-store-tolerant runner executes the list
    Then the run aborts rather than skipping the row policy
    And the same read-only error is skipped only when the inventoried policy is on the very table the statement targets

  # Named collections are server-global. Two stacks on one ClickHouse (haven) each
  # drop and recreate theirs at boot, so a shared name let the last booter repoint
  # every other stack's engine tables at its own PostgreSQL database.
  @unit
  Scenario: Each ClickHouse database provisions its own named collection
    Given two LangWatchQL databases on the same ClickHouse server, in sql mode
    When the self-provisioning statements are rendered for each
    Then each creates a named collection whose name carries its own database
    And each database's PostgreSQL-engine tables read only through its own collection

  # A config store belongs to one server, and released chart installs bound their engine
  # tables to lwql_postgres. ClickHouse refuses to attach a table whose collection is gone,
  # and the upgrade converges before the ClickHouse pods roll onto the new config.
  @unit
  Scenario: Rendered mode keeps the named collection released chart installs bound their engine tables to
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    When the access config is rendered and the provisioning statements run
    Then the delivered collection and every PostgreSQL-engine table name lwql_postgres
    And an upgrade's converge that runs before the ClickHouse pods roll finds that collection already mounted
    And the rolled pods attach every engine table the previous release created

  # A server whose previous config delivered only lwql_postgres_<database> keeps its tables
  # bound to that name through the pre-roll converge, so the new config must deliver it too.
  # Only a hand-made SQL collection of that name on a chart ClickHouse would clash (670).
  @unit
  Scenario: Rendered mode also delivers the per-database collection name a previous config bound tables to
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    When the access config is rendered
    Then config.d delivers lwql_postgres_<database> beside lwql_postgres with the same connection
    And a table bound to either name still attaches once the ClickHouse pods roll

  # One catalog read per converge.
  @unit
  Scenario: A rendered converge binds each engine table to a collection the server holds
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    And the server may hold lwql_postgres, lwql_postgres_<database>, or both
    When a converge or the reconvergence check creates or replaces an engine table
    Then the table keeps its current binding while that collection exists on the server
    And otherwise it binds to lwql_postgres when the server holds it, else to lwql_postgres_<database>
    And with neither on the server it binds to lwql_postgres and fails with 669, as before

  # A 669 outside a NAMED COLLECTION statement means the collection is absent: the
  # engine table was never created, and every view over it would fail later as
  # UNKNOWN_TABLE, naming neither the table nor the collection.
  @unit
  Scenario: A missing named collection fails provisioning at the engine table that needs it
    Given a PostgreSQL-engine table statement rejected because the named collection does not exist
    When the config-store-tolerant runner executes the list
    Then the run aborts at that statement rather than skipping it
    And the failure is logged with the table it was creating and the collection it could not find

  @unit
  Scenario: A provisioning failure over a missing table names both objects
    Given a view statement rejected because the table it reads does not exist
    When the config-store-tolerant runner executes the list
    Then the failure is logged with the view it was creating and the missing table

  # Issue #8258: the app owns the LangWatchQL access model on every distribution,
  # so the chart-managed ClickHouse renderer must render none of it — no
  # identity, profile, row policy or named collection — while still granting the
  # default user the management privileges the app's convergence needs at boot.
  @unit
  Scenario: Chart-managed ClickHouse renders no LangWatchQL access model
    Given the clickhouse-serverless renderer runs with any input
    When the rendered users.d and config.d output is inspected
    Then no langwatch_lwql user, lwql_restricted profile, row policy or lwql_postgres named collection is rendered
    And the default user keeps access_management and named_collection_control and the custom_ settings prefix

  # Issue #8258: a helm upgrade can boot the app against the OLD ClickHouse pod,
  # which still serves users.d/lwql.yaml, so the access-model DDL is skipped as
  # config-store-owned (495). Moments later the pod rolls to the new chart, which
  # renders no access model — the XML identity is gone and, without this, nothing
  # re-provisions until the next app boot. The deploy task is a short-lived
  # process, so the worker checks instead: a stateless ownership probe decides
  # from each snapshot alone, never inferring from history. The probe reports
  # which store owns the model right now — the config store (the old pod still
  # rendering it), the SQL store (the app-owned model is already live), or
  # neither. Config store → keep waiting; SQL store → nothing to do; neither →
  # re-provision the app-owned model. A probe that throws (ClickHouse mid-roll) is
  # treated as still-waiting and never re-provisions on the failure alone.
  @unit
  Scenario: The app re-provisions once the ClickHouse config store releases the LangWatchQL access model
    Given the worker's reconvergence check probes a stateless LangWatchQL ownership probe after a chart upgrade
    When a probe finds the model is owned by neither the config store nor the SQL store
    Then the app re-provisions the app-owned access model, and later probes find the SQL store and do nothing
    And while the config store still owns the model each later check probes again
    And when the SQL store already owns the model the probe does nothing
    And a probe error alone never re-provisions — the next check probes again

  # Shutdown: the check is a worker-hosted process manager, and the worker drains
  # its outbox before it closes the app, so a re-provision is never left running
  # against a torn-down app — the intent awaits the whole convergence.
  @unit
  Scenario: A re-provision in flight finishes before the worker lets the app close
    Given the reconvergence intent has started a re-provision
    When the worker begins draining for shutdown
    Then the intent resolves only once the re-provision has finished

  # Issue #8726: a deploy's converge can fail while ClickHouse pods are still
  # re-mounting the access config (named collection missing, a replica terminating),
  # and ClickHouse can keep rolling for hours. The upgrade gate does not run the
  # converge again, so the worker checks, level-triggered and with no end: every
  # 5 minutes one check across the fleet reads the system tables (and the
  # PostgreSQL catalog) for the app-owned objects the catalog expects, and
  # repairs only the objects that are absent. A column change is a deploy's to
  # converge, never the check's. Rendered mode never touches the config-store-owned
  # entities; sql mode keeps the owner probe above. An operator who will not wait
  # for the next check uses Ops > Upgrades Retry.
  @unit
  Scenario: The reconvergence check runs every 5 minutes with no end and no per-worker state
    Given the worker's scheduled reconvergence process
    When its wake fires, slot after slot, on whichever worker holds the schedule
    Then each slot asks for exactly one check, keyed by the slot so a repeat dedupes
    And no budget ends the checks
    And a check run by any worker decides from what the databases hold, never from what an earlier check did

  @unit
  Scenario: The reconvergence check converges nothing while every app-owned LangWatchQL object is in place
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    And the key map, the PostgreSQL engine tables, the views and the app functions exist
    And the reader role may select every approved PostgreSQL view
    When the reconvergence check runs
    Then it runs catalog reads only and no DDL

  @unit
  Scenario: The reconvergence check converges the app-owned LangWatchQL objects it finds missing
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    And an app-owned object is missing
    When the reconvergence check runs
    Then it creates only the missing objects, and the views over an engine table it replaces
    And it creates the key map or an app function only when that one is missing
    And in PostgreSQL it creates only the missing approved views, then grants the reader SELECT on each missing or ungranted one
    And it leaves the user, settings profile, row policies and named collection to the config store
    And a ClickHouse that cannot be read converges nothing, and the next check reads again
    And a PostgreSQL that cannot be read is unknown: a warning, no converge, and its last alert left as it was

  # During a rollout old and new workers run the check side by side. The check
  # counts a view as drift only when it lacks a column this worker's catalog
  # declares, never for an extra one, so a newer deploy that added a column looks
  # healthy to an older worker, which leaves the newer view alone. Its grants are
  # additive and never revoke the shared reader, so a view only the newer catalog has keeps its
  # SELECT. A newer deploy that only removed a column is put back to the older
  # view by an older worker, and the newer worker accepts the extra column: the
  # view settles on the union of the columns both catalogs need, so it stops
  # flapping until the next deploy. The check compares column names
  # only, and a repair rewrites the whole view from the older worker's catalog,
  # so it can also revert a newer deploy's type, expression, dedup or filter
  # change, which the newer worker does not detect. Ship such a change in two
  # deploys too: the second only once no older worker runs.
  # A deploy that removes one column and adds another (a rename included) is not
  # settled by the union: a worker that needs the removed column and one that
  # needs the added column would each replace the other's view at every check
  # while both run. So such a deploy ships in two: first add the new column and
  # keep the old one, then drop the old one once no older worker runs.
  @unit
  Scenario: An older worker never rewrites a newer view for columns it does not declare
    Given a newer deploy has converged views and approved views that added columns this worker's catalog does not declare
    When this worker's reconvergence check runs
    Then it finds no drift and runs no DDL
    And repairing a missing or ungranted approved view grants SELECT on that view alone and never revokes the shared reader
    And the scoped-reader group's SELECT is revoked on every shared view and on any scoped copy that fails the scoped-view check
    And a deploy's converge still revokes and grants the shared reader's whole set
    And a deploy's converge or a repair warns, naming any scoped copy the scoped-reader group still cannot select

  @integration
  Scenario: A scoped view a deploy converge restores regains the scoped-reader group's SELECT
    Given the scoped-reader group has SELECT on a row-scoped copy in lwql_scoped
    And that copy is replaced by an unscoped look-alike and the group loses its SELECT
    When a deploy's converge runs and restores the row-scoped copy
    Then the scoped-reader group has SELECT on it again, with no manual step

  # Scoped readers read copies of the approved views in schema lwql_scoped, under
  # the same names. Each copy reads the base tables directly and carries a
  # per-reader row scope: a login sees only the projects of the organizations
  # whose lwql_org_<md5(organizationId)> role it is a member of, or whose label's
  # lwql_placement_<md5(Organization.privateClickHouseLabel)> role, and no login is
  # exempt. The shared lwql_* views keep main's definition; the shared reader reads
  # those and keeps every row.
  @integration
  Scenario: Each Postgres reader login sees only its own organizations' projects
    Given two logins in the scoped-reader group, each holding one organization's role
    And the shared reader login
    When the shared reader reads every shared view and each organization login every scoped copy
    Then the shared reader sees exactly the TenantIds the base tables hold for each view
    And each organization login sees only its organization's projects
    And its rows equal the shared reader's rows filtered to that organization

  @integration
  Scenario: A Postgres reader's row scope follows a project moved to another organization
    Given a project belongs to org_a and an org_b login reads every scoped copy
    When the project moves to a team of org_b
    Then the org_a login no longer sees the moved project
    And the org_b login keeps every row it saw before and sees the moved project's rows through a project-path view

  @integration
  Scenario: A Postgres reader login with no organization role sees no rows
    Given a login in the scoped-reader group that holds no organization role
    When it reads every scoped copy
    Then every copy returns no rows

  # A copy without the barrier lets a caller's leaky function see rows the
  # scope predicate would remove; the barrier must not cost the tenant filter
  # its pushdown onto the scan of the relation carrying the project id.
  @integration
  Scenario: Every scoped copy is a security barrier and keeps the tenant filter pushed down
    Given the scoped copies are provisioned
    Then every one is created with security_barrier=true
    And on the deepest join paths an organization login's TenantId filter is applied on the tenant relation's scan
    And no subquery scan above the barrier carries that filter

  # The scoped-reader group's grant reads the live copy's stored definition
  # (pg_get_viewdef): it must be a security barrier and carry the org-role lookup,
  # the pg_auth_members join and the rolname = current_user tie.
  @integration
  Scenario: The scoped-reader group is granted only a live view that is provably row-scoped
    Given a live copy in lwql_scoped that is unscoped, or carries the org-role lookup without the membership join or the current-user tie
    And the scoped-reader group holds a stale SELECT on it
    When the app grants the scoped copies
    Then the group's SELECT on that copy is revoked
    And the group keeps SELECT on every row-scoped copy

  @integration
  Scenario: Provisioning without the scoped-reader group is unchanged
    Given a deployment where the scoped-reader group does not exist
    When the app provisions the approved views
    Then provisioning succeeds without creating the group
    And no lwql_scoped schema exists, and the shared views keep main's definition
    And the shared reader still reads every view

  @integration
  Scenario: The scoped-reader state read reports nothing and raises nothing without the group
    Given live copies, and a group name that may or may not exist
    When the converge reads the scoped-reader group's reach
    Then a group that does not exist yields no copy, no shared grant and no error
    And a copy passes only when it is a security barrier carrying the row scope tied to the current user
    And a copy is granted only when the group holds USAGE on lwql_scoped and SELECT on the copy
    And the scoped schema is this installation's only when its comment names this app schema

  # Scoped readers read copies in schema lwql_scoped that read base tables
  # directly; no older version writes that schema, so its converge (a rollback's
  # included) cannot unscope them. Shared lwql_* views keep main's definition.
  @integration
  Scenario: An older version's converge cannot weaken a scoped copy
    Given the scoped-reader group has SELECT on every scoped copy
    When an older version's converge rewrites the shared views, its drop-and-create fallback included
    Then every scoped copy's stored definition and options are unchanged
    And the group can select no relation outside the scoped copies that pass the scoped-view check
    And each organization login sees only its organizations' rows through every scoped copy

  @integration
  Scenario: Without CREATE on the database, the scoped part fails closed
    Given the scoped-reader group exists, lwql_scoped is absent and the app role lacks CREATE on the database
    When a deploy's converge runs
    Then the shared views and the shared reader's grants converge as without the group
    And a warning says the scoped schema is absent
    And the group can select no relation

  # lwql_scoped is one per database, the app schema one per installation: the
  # schema's comment names the app schema that created it, so two installations
  # sharing a database never write each other's copies.
  @integration
  Scenario: A scoped schema marked as another installation's is left alone
    Given the scoped-reader group exists and lwql_scoped exists with a comment naming another app schema
    When a deploy's converge runs
    Then no copy is written into it and the group is granted nothing in it
    And the group can select no relation
    And a warning says lwql_scoped is not marked as this installation's

  @unit
  Scenario: The reconvergence check guards every scoped copy
    Given the scoped-reader group exists
    And it holds SELECT on a shared view, one copy is absent, one is replaced by an unscoped look-alike, and one lacks its grant
    When the reconvergence check runs
    Then it revokes the group on the shared view and the look-alike before any DDL
    And it rebuilds only the absent and unscoped copies, and no shared view
    And it grants the group each copy only once it passes the scoped-view check

  @integration
  Scenario: Scoped copies exist only where the scoped-reader group does
    Given no scoped-reader group
    When a deploy's converge runs
    Then no lwql_scoped schema exists and the check reports no scoped gap
    When the group is created and the next reconvergence check runs
    Then every scoped copy exists and the group has USAGE on lwql_scoped only

  # A deploy converges views after the engine tables and stops at the first
  # failing statement, so a deploy whose PostgreSQL bridge fails never replaces
  # the views over fact tables. The check is the backstop (#9245).
  @unit
  Scenario: The reconvergence check replaces a view a deploy left on an older definition
    Given a view is present but lacks a column this worker's catalog declares
    When the reconvergence check runs
    Then it names that view as drift, and the converge replaces it with CREATE OR REPLACE VIEW
    And it does so even when the named collection cannot be confirmed, before raising that

  # A PostgreSQL-backed view reads the columns of its engine table, which a deploy
  # whose bridge failed left on the older catalog under current credentials.
  @unit
  Scenario: The reconvergence check rebuilds the engine table under a PostgreSQL-backed view that lacks a column
    Given a PostgreSQL-backed view lacks a column this worker's catalog declares
    And its engine table is stamped with the current credentials
    When the reconvergence check runs
    Then it names that engine table as drift along with the view
    And the converge rebuilds the engine table before the view, only once the named collection is confirmed
    And while the collection is unconfirmed it replaces neither, and still raises the unconfirmed collection

  @unit
  Scenario: The reconvergence check reads a present view with no column data as unknown, not as drift
    Given a view is present but the column read returns no columns for it
    When the reconvergence check runs
    Then it does not name that view as drift

  @unit
  Scenario: The reconvergence check skips the PostgreSQL half when the reader role and approved views are in place
    Given the reader role may select every approved view
    When the reconvergence check converges a ClickHouse drift
    Then it runs no PostgreSQL statement
    And a drift in PostgreSQL alone runs no ClickHouse DDL

  @unit
  Scenario: A PostgreSQL failure does not stop the ClickHouse objects converging
    Given PostgreSQL refuses the reader role, as a managed server without CREATEROLE does
    When a converge runs
    Then the refusal is logged with its own message, its SQLSTATE and no secret
    And the ClickHouse objects still converge
    And the run then fails, so the upgrade names it

  @unit
  Scenario: The PostgreSQL reader's grants change in one transaction
    Given the reader role's grants are converged
    When the revokes and the grants run
    Then they run as one statement, revokes first, so a live read never sees the role without its grants

  # The alert keeps the deploy runner's messages, "lwql provisioning failed creating
  # ClickHouse objects" and "lwql provisioning failed creating PostgreSQL objects", one per
  # store, with a stable error_signature field (the PostgreSQL one carries its SQLSTATE).
  # Each worker logs it at error on the first failure, when the failure changes and hourly
  # while it holds, and at warn in between. The alert matches level=error and the message.
  @unit
  Scenario: A failed converge is retried by the next check and alerts once per change of failure
    Given the reconvergence check's converge of the app-owned objects failed
    When later checks fail the same way
    Then each logs a warning that the check retries, without crashing the worker
    And the error-level alert is logged on the first failure, when the failure changes, and when the last one is over an hour old
    And a check that finds that store converged clears it, so its next failure alerts again
    And a PostgreSQL failure alerts with its own message, its code and SQLSTATE, and ClickHouse still converges
    And the alert line carries the failure's error_signature
    And a check that cannot read PostgreSQL leaves its last alert as it was
    And the converge's own statement failure is logged at warn in other words on the check's path, and at error with the alert's message on a deploy's

  @integration
  Scenario: A failed converge never removes a working engine table
    Given a rendered install whose PostgreSQL engine tables exist and answer
    When the named collection disappears and a converge runs and fails
    Then every engine table still exists and still answers
    And each engine table is replaced in one statement, never dropped first

  @integration
  Scenario: A converge over present views and engine tables succeeds again and the views still answer
    Given a rendered install whose engine tables and the views over them exist and answer
    When a full converge runs again, and then a check's converge of one engine table
    Then both succeed, each engine table replaced under the views that read it
    And every view still answers

  # Issue #8858: ClickHouse builds each PostgreSQL engine table's connection pool once, at
  # CREATE or ATTACH, so a reloaded named collection never reaches it. Each engine table's
  # COMMENT carries a fingerprint of the collection values it was built on, and a table whose
  # fingerprint is not the current one is drift. A config store can load the new collection
  # after a converge has run, so a table is stamped only once two reads show ClickHouse holds
  # the app's values: one through the collection, one with the app's own values (the reader
  # role has one password, so both succeeding means the collection carries the app's).
  @unit
  Scenario: An engine table carries a fingerprint of the named collection's values, never the password
    Given the PostgreSQL host, port, database, reader and password the app renders into the named collection
    When an engine table is stamped with them
    Then its comment carries a short fingerprint of those values
    And the same values always give the same fingerprint
    And a changed password, or any other changed value, gives a different one
    And the comment never contains the password

  @unit
  Scenario: The reconvergence check rebuilds an engine table built on other credentials
    Given LWQL_ACCESS_MODEL_MODE is unset or "rendered"
    And an engine table's comment carries another credential fingerprint, or none as a table from before #8858 does
    When the reconvergence check runs
    Then it names that engine table as drift
    And once ClickHouse is shown to hold the app's values it replaces that table and the views over it, stamped
    And the task gates a sql-mode check the same way, so the next check finds that table converged

  @unit
  Scenario: No engine table is rebuilt until ClickHouse holds the app's collection values
    Given an engine table built on other credentials
    When a read through the named collection fails, or a read with the app's own values does not authenticate
    Then the check leaves that engine table in place, logs at warn which read failed with no secret, and fails the converge
    And it still creates an absent engine table, unstamped
    And a deploy's converge replaces the engine tables unstamped, so a later check rebuilds them
    And a sql-mode deploy stamps them unprobed only once its own batch rewrote the collection, and reads first where that rewrite was skipped
    And the next check reads again

  # An unqualified relation resolves through the reader role's search_path, which provisioning never
  # sets, so a probe without a schema can fail UNKNOWN_TABLE where the views live elsewhere.
  @unit
  Scenario: The collection probe reads the approved view in the app's PostgreSQL schema
    Given the approved views live in a PostgreSQL schema other than public
    When the check reads through the named collection and with the app's own values
    Then both reads bind that schema as a query parameter, so neither fails for the schema alone

  # The reader role's search_path is never set and its default can exclude the app schema, so an
  # engine table names it itself.
  @unit
  Scenario: Engine tables read the app's PostgreSQL schema
    Given the app's PostgreSQL schema is langwatch_db
    When the engine table statements are built
    Then every engine table names that schema in its ENGINE clause

  @unit
  Scenario: The reconvergence check rebuilds an engine table built before the schema was pinned
    Given an engine table stamped by a fingerprint that did not include the schema
    When the reconvergence check runs
    Then it names that engine table as drift

  # A replica that has not loaded the new collection would build its copy of a replaced table on
  # the old values, so on a cluster (CLICKHOUSE_CLUSTER, set by the chart past one replica) each
  # read runs on every replica.
  @unit
  Scenario: The credential reads cover every replica of a cluster
    Given CLICKHOUSE_CLUSTER names the ClickHouse cluster
    When the check reads through the named collection and with the app's own values
    Then each read runs on every replica of that cluster and reads no row
    And it passes only when every replica passes
    And with no cluster named each read runs on the server the app reaches

  # The first failure's time is kept in Redis, shared by every worker, so the alert does not wait
  # for one worker to run several checks in a row.
  @unit
  Scenario: A collection that stays unconfirmed alerts 15 minutes after the first failed check
    Given a check left engine tables on their old credentials because the reads did not pass
    When later checks find the same, on any worker
    Then each logs a warning until a check runs 15 minutes or more after the first, which logs the ClickHouse alert at error with its error_signature
    And while it holds the alert repeats hourly, like any other failed converge
    And a check that converges the tables starts the clock again
    And a PostgreSQL failure in the same checks leaves the clock running

  @integration
  Scenario: A rotated reader password reaches the engine tables without a ClickHouse restart
    Given a rendered install on a ClickHouse cluster whose engine tables were built on the reader's first password
    When the password changes and a deploy converges before ClickHouse loads the new collection
    Then the check leaves the engine tables in place while the collection still holds the old password
    And once the collection holds the new password the check rebuilds them, stamped
    And they answer after every reader connection is ended, so no pool keeps the old password
    And a worker still on the old password rebuilds nothing

  @integration
  Scenario: An sql-mode deploy rotates the reader password while engine tables use the collection
    Given an sql-mode install whose engine tables read through the app's named collection
    When the reader's password changes and a second deploy converges
    Then the deploy writes the collection in place, never dropping one the tables use
    And the engine tables answer on the new password

  @e2e
  Scenario: A three-replica deployment reconverges LangWatchQL after provisioning failed during a ClickHouse outage
    Given a three-replica rendered-mode install whose PostgreSQL engine tables are missing
    And the app boots while every ClickHouse replica is down, so its converge fails
    When ClickHouse comes back and no further deploy runs
    Then within one check interval every engine table exists on every replica
    And the restricted identity reads the PostgreSQL-backed views

  @e2e
  Scenario: A single-node upgrade that restarts ClickHouse reconverges LangWatchQL
    Given a single-node rendered-mode install whose PostgreSQL engine tables are missing
    When an upgrade restarts the only ClickHouse replica and no further deploy runs
    Then within one check interval every engine table exists
    And the restricted identity reads the PostgreSQL-backed views

  @integration
  Scenario: A rendered install whose named collection appears late converges on a later check
    Given a rendered-mode ClickHouse whose config store has not mounted the named collection yet
    When checks run and their converges fail at the PostgreSQL engine tables, the PostgreSQL half converging regardless
    And the named collection then appears
    Then the next check, on any worker and with no boot, creates every engine table and view
    And a later check converges nothing

  @unit
  Scenario: A failed provisioning statement logs the ClickHouse error code and name
    Given a provisioning statement fails on the ClickHouse server
    When the runner logs the failure
    Then the log carries the numeric ClickHouse code and its name, such as 669 and NAMED_COLLECTION_DOESNT_EXIST
    And a failure that never reached the server, such as a timeout, logs no code
    And the log never carries the statement text or a secret

  # The re-provision gate is only as trustworthy as the probe behind it, so the
  # ownership classification is split from its I/O and unit-tested directly: a
  # pure classifier over two counts (config-store entities, SQL-store users) and
  # a probe that reads those counts against an injected client. The config store
  # wins whenever it still renders an entity; else the app-owned SQL-store user
  # if present; else neither. Connectivity is proven first, so an unreachable
  # ClickHouse makes the probe throw rather than report a spurious "neither" the
  # check would re-provision against. The SQL-store count excludes the config
  # store's `users_xml` rather than pinning one storage kind.
  @unit
  Scenario: The ownership probe classifies who owns the LangWatchQL access model
    Given the ownership classifier reads a config-store entity count and a SQL-store user count
    When the config store still renders any entity the classifier reports the config store owns the model
    And when only the app-owned SQL-store user is present the classifier reports the SQL store owns it
    And when neither count is positive the classifier reports the model is owned by neither
    When the probe cannot reach ClickHouse it throws rather than reporting neither owns the model
    And the probe counts SQL-store users by the restricted user name excluding the config store's users_xml

  @integration
  Scenario: The lock is a transaction-scoped Postgres advisory lock on the global key
    Given a pod holds the LangWatchQL self-provision lock inside its transaction
    Then another connection cannot acquire the same key while it is held
    And the key becomes acquirable again once the transaction ends

# --- AC Coverage Map ---
# Issue #6480 ACs → scenarios (grouped as in the issue body).
#
# Isolation verification (first step, gates the rest):
# AC "Testcontainers suite against CH 25.10 proves: SQL-text override attempts fail"
#   → Scenario: Overriding the tenant setting in query text cannot reach another tenant's rows without that tenant's valid key hash
#   → Scenario: Overriding a pinned setting in query text is rejected by profile constraints
# AC "row policy holds under CTE/UNION/JOIN/subquery"
#   → Scenario: Row policy holds inside a CTE
#   → Scenario: Row policy holds across UNION ALL branches
#   → Scenario: Row policy holds on both sides of a JOIN
#   → Scenario: Row policy holds inside subqueries
# AC "empty/garbage key context yields zero rows, never all rows"
#   → Scenario: Empty key context yields zero rows, never all rows
#   → Scenario: Garbage key context yields zero rows, never all rows
# AC "key-hash appears in query_log without exposing the raw key" (ADR-200: the project, not the hash)
#   → Scenario: The query log names the tenant without the raw key or its hash
# AC "key-map refresh has a bounded revocation lag"
#   → Scenario: Revoking a key hash from the key map takes effect within the stated revocation bound
# (supporting invariants of the same proof: baseline read, key-map hygiene, multi-statement)
#   → Scenario: Restricted identity with a valid key context reads only its own tenant's rows
#   → Scenario: The restricted identity cannot enumerate the key map beyond its own key
#   → Scenario: Multiple statements in one request are rejected
#
# LangWatchQL schema (the analytics.* catalog and the views over the fact tables):
# AC "Expose a stable analytics.* namespace; every exposed view declares grain,
#     join keys, sensitivity, freshness"
#   → Scenario: Every LangWatchQL view declares its grain, join keys, and time column
#   → Scenario: The catalog's declared columns match the tables the views read
#   → Scenario: Every LangWatchQL view names the column that prunes its partitions
#   → Scenario: A pre-aggregated view declares that its rows merge rather than supersede
#     (issue #6856: the analytics projections and their per-minute rollups join
#      the catalog, and a rollup's source is an AggregatingMergeTree — its rows
#      for one key are SUMMED rather than superseded, which is a third answer to
#      "which row survives" and cannot be inferred from the other two)
#   → Scenario: A pre-aggregated view returns one merged row per bucket
#     (the same claim proven against the shipped table: partial rows in
#      separate parts, one summed row out, every measure read back against a
#      total no other measure shares — a bucket whose measures share a value
#      cannot tell a mislabelled measure from a correct one)
#   → Scenario: A summed measure reads the column it is named after
#     (the declaration is single-sourced: name, published type and "this is a
#      sum" are stated once and the SQL is derived, because a cast returns a
#      number whatever column it reads)
#   → Scenario: A pre-aggregated view advertises its whole bucket key as its join keys
#     (every column of a bucket is a sum, so a join matching part of the key
#      adds several buckets together rather than repeating a row)
#   → Scenario: A view whose sort key moves declares the strategy that deduplicates it
#   → Scenario: A view whose sort key moves is deduplicated by its own identity
#     (evaluation_analytics folds a moving watermark into OccurredAt, which is
#      part of its sort key, so FINAL keeps every lifecycle version and every
#      aggregate counts the evaluation once per version)
#   → Scenario: Every LangWatchQL view's dedup declaration matches the table it reads
#     (the rule the catalog states and nothing enforced: the declared keys are
#      the source's sort key, and the declared merge behaviour is its engine)
# AC "Derive content-gated fields from the existing visibility stack — never a second
#     handwritten gated-field list; keep a parity test"
#   → Scenario: The gated column set is derived from the data privacy policy, not hand-listed
#   → Scenario: Captured content is reachable only through the gated columns
#   → Scenario: The analytics-optimised views expose no captured content
#     (issue #6856: the analytics projections carry no captured input or output
#      at all, and every attribute map in the catalog is filtered against the
#      same policy — the map is the one place a view can leak content without
#      naming a gated column)
# (supporting invariants of the same proof: the views are bounded by the same row
#  policies as the tables under them, the grant is the exposed surface, and the
#  views are usable at scale)
#   → Scenario: A LangWatchQL view returns only the calling tenant's rows
#   → Scenario: A LangWatchQL view returns one row per logical record, the latest version
#   → Scenario: A plain span_metrics read counts a residual duplicate span
#   → Scenario: A column no LangWatchQL view exposes is unreachable, not merely unselected
#   → Scenario: Reading the physical fact table directly is policed the same way
#   → Scenario: Row policies leave the application's own reads untouched
#   → Scenario: A time predicate on a LangWatchQL view prunes partitions
#
# Product:
# AC "schema discovery scoped to own permissions"
#   → Scenario: Authenticated client discovers its LangWatchQL schema scoped to its own permissions
#     (the catalog carries a per-column unit and a view-level gate; a view
#      the caller can read nothing in is absent rather than listed-and-refused)
#   → Scenario: The schema endpoint names which permission unlocks each gated column
#     (per-column gate kinds, not a collapsed boolean)
# AC "execute native ClickHouse SQL via REST" → Scenario: Client executes native ClickHouse SQL through the documented REST endpoint
# AC "typed columns, rows, stats, diagnostics" → Scenario: Results carry typed columns, rows, execution statistics, and diagnostics
# AC "parameterized queries re-run deterministically"
#   → Scenario: Parameterized queries re-run deterministically through the REST API
#   → Scenario: A parameterized query missing a bound value is refused before execution
#     (the failure path of the same feature, refused at the gateway)
#
# Answerable-question coverage (one scenario each, same titles in order). Each
# bound case asserts the value its seed implies — the percentile, the rate, the
# sum — against a second tenant seeded in the same window, so "only the
# authenticated tenant contributed" is proven by the number itself:
# p50/p95/p99 → Latency percentiles by model in time buckets
# error rate vs previous period → Error rate versus the previous equivalent period
# rolling windows → Rolling windows over trace metrics
# cost by project/model/prompt-version → Cost by project, model, and prompt version via dimension joins by name
#   → Scenario: Cost by project, model, and prompt version (by identifier)
#   → Scenario: Cost attributed to dimension names rather than identifiers
#     (the by-NAME half joins the PostgreSQL-resident project and prompt
#      dimensions; the model is already a name on the fact table, so nothing is
#      mapped to resolve it)
# token/cost outliers → Token and cost outliers
# evaluation distributions/pass rates → Evaluation score distributions and pass rates by model and prompt version
# annotation-vs-evaluation agreement → Annotation-versus-evaluation agreement
#   (two cases: the agreement rate itself, and the isolation half stated
#    separately because the aggregate would have the same shape if the other
#    tenant's annotations had joined in)
# A then B → Traces containing operation A then operation B
# time between events → Time between two events in a trace
# first failure/retry → First failure and first retry per trace
# experiment comparisons → Experiment run comparisons
#   → Scenario: Run comparisons across simulation batches
#     (the run grouping ClickHouse holds)
#   → Scenario: Experiment run comparisons
#     (the experiment-shaped comparison — @unimplemented, awaiting a
#      ClickHouse-resident experiment-runs view, issue #7334)
# fanout warning → Fanout warning on a trace-to-span join
#
# Tenant isolation and authorization:
# AC "scope derived exclusively from server context" → Scenario: Tenant scope derives exclusively from authenticated server context
# AC "row policies independently prevent cross-tenant reads, verified against the restricted identity"
#   → the bound isolation-proof scenarios (baseline + CTE/UNION/JOIN/subquery above)
# AC "content-gated fields refused in every expression position" → Scenario: Content-gated fields are refused in every expression position
#   → Scenario: A view withheld from a caller cannot be named in a query
#     (the view-level half of the same gate: absent from the published schema
#      is not the same as out of reach, and the validator's allowed-table set is
#      what makes it the second thing)
# AC "row-policy + zero-rows-on-garbage-key on PG-engine mapped tables (PG container)"
#   → Scenario: A PG-resident table is readable through ClickHouse only within the caller's tenant rows
#   → Scenario: Garbage key context yields zero rows from a PG-engine mapped table
#   → Scenario: Row policy on a PG-engine mapped table holds under CTE, UNION, JOIN, and subquery shapes
#   → Scenario: Every PostgreSQL-resident view in the catalog is tenant-scoped
#     ("for every table still served via the named collection at ship time":
#      the case iterates the shipped catalog rather than naming one table, so a
#      view added without a policy fails it with no test edit)
#
# Reaching PostgreSQL-resident data:
# AC "per-table latency + load measurements recorded before projections" → recorded in the
#    PG-mapping PR (process AC); the load half is measured on every run by:
#   → Scenario: The row-policy predicate is not pushed down to PostgreSQL
#     (the finding: a policy predicate never reaches the primary, in any form)
#   → Scenario: The LangWatchQL view sends a tenant predicate PostgreSQL can use
#   → Scenario: The LangWatchQL view bounds what PostgreSQL reads to the caller's tenant
#     (rows off the primary, from PostgreSQL's own accounting — the number the
#      projection-fallback decision turns on)
#   → Scenario: A wrong tenant predicate costs a wrong read and never a wrong answer
#     (what makes the predicate a performance control rather than a second
#      security boundary: get it wrong and the row policy still decides)
#   → Scenario: The dedicated PG role is bounded by a statement timeout and a connection cap
# AC "failing tables fall back to projection, documented"
#   → Scenario: A PG-resident table that fails the measured bar is served via projection instead
#     (still @unimplemented: no mapped table has failed the bar, so no fallback
#      exists to exercise — see the note above the scenario)
# AC "AnnotationIds partial projection resolved one way" → Scenario: Annotation data has exactly one source at ship time
#   (still @unimplemented: the LangWatchQL schema now has a single annotation
#    source, but `trace_summaries.AnnotationIds` still backs the product's own
#    has-annotation filter, so the projection itself is neither removed nor
#    widened — see the note above the scenario)
#
# Read-only and exfiltration:
# AC "single read query; writes/DDL/roles/settings/temp/system rejected by the identity"
#   → Scenario: Writes, DDL, and temporary objects are rejected by the restricted identity itself
#   → Scenario: Multiple statements in one request are rejected
#   → Scenario: Overriding a pinned setting in query text is rejected by profile constraints
#   → Scenario: System and internal schema access is rejected for the restricted identity
# AC "table functions blocked by AST policy and grants"
#   → Scenario: Table functions are rejected for the restricted identity by grants
#   → Scenario: External and table-function access is blocked by AST policy before reaching the database
#   → Scenario: Only the functions a LangWatchQL question needs can be called
#     (the name allowlist beside the positional table-function rule: a function
#      is listed because a LangWatchQL question needs it, never because it looks harmless)
# AC "credentials never reach the caller"
#   → Scenario: PG connection credentials are not exposed to the restricted identity
#   → Scenario: Query database credentials never reach the caller
#     (both directions — never volunteered, and refused when asked for outright,
#      which is what the function allowlist made true)
# AC "missing parser/identity/policy fails closed" → Scenario: Missing parser, restricted identity, or row policy fails closed
#
# Resource safety:
# AC "database-enforced ceilings" → Scenario: Database-enforced ceilings bound every resource dimension
#   (the settings profile pins readonly, max_execution_time and max_memory_usage CONST;
#    the endpoint adds row and byte ceilings on what is returned, and can relax neither)
# AC "pathological join contained; no tenant monopoly" → Scenario: A pathological join is contained within its resource envelope
# AC "overflow throws, never silent truncation" → Scenario: Overflow throws and never silently truncates
#   (#8085: the row cap is applied to the statement — a default LIMIT appended, a
#    too-high one refused as LIMIT_TOO_HIGH — and the byte ceiling is a hard
#    lwql_result_too_large error, so no partial result is ever returned)
#
# Diagnostics:
# AC "four rules, each fixture-triggered"
#   → Scenario: Fanout warning on a trace-to-span join (POSSIBLE_FANOUT)
#   → Scenario: Incomplete or misaligned comparison period diagnostic fires (INCOMPLETE_COMPARISON_PERIOD)
#   → Scenario: Missing time buckets diagnostic fires (MISSING_TIME_BUCKETS)
#   (the RESULT_TRUNCATED rule was removed in #8085 with the truncated flag)
# AC "clean = no known issue detected" → Scenario: Clean diagnostic status is documented as no known issue detected
# (a fifth rule beyond the four the issue scopes, because the partition-pruning
#  measurement recorded in src/server/analytics/lwql/provisioning/catalogStatements.ts puts an
#  eight-fold read cost on the shape it reports)
#   → Scenario: An unbounded read is reported as covering the whole history (UNBOUNDED_TIME_RANGE)
#
# Non-goals:
# AC "no PostgreSQL native-SQL endpoint" → Scenario: No PostgreSQL native-SQL execution endpoint exists
# AC "no custom query language/grammar/compiler/IR" → Scenario: No custom query language and no new BI platform dependency ships
# AC "no Cube/Trino/BI platform" → same scenario
# AC "no UI, NL-to-SQL, or automatic query rewriting" → Scenario: Submitted SQL is never automatically rewritten
# AC "ADR documents the table-function/SSRF policy" → Scenario: The table-function and SSRF policy is captured as an ADR
#
# PG-role containment invariants from the design (named-collection role limits):
#   → Scenario: The dedicated PG role is read-only at the PostgreSQL layer
#   → Scenario: The restricted identity cannot write through a PG-engine mapped table
#   → Scenario: Every approved view is named under the prefix the reader's grants match

  # The self-provisioning DDL embeds the restricted identity's password and the
  # named collection's PostgreSQL reader password, and a ClickHouse error echoes
  # the statement that failed. Because the DDL escapes those passwords (a quote
  # or backslash is doubled), a value-based redaction cannot be relied on to
  # strip them. Self-provisioning is non-fatal by contract (the pod boots, the
  # endpoint stays refused), so the failure is logged — but never the statement
  # text or the raw error message. Only the statement kind, its position, and the
  # numeric error code and exception type are logged.
  @unit
  Scenario: A failed self-provisioning run is logged without leaking a password
    Given the self-provisioned ClickHouse access model whose DDL embeds the restricted user's password
    When a statement fails and the error echoes that DDL
    Then the logged failure carries only the statement kind, position and error code
    And neither the password in any escaped form nor the statement text is logged

  # Self-provisioning is non-fatal by contract, and that must hold for a
  # misconfigured connection too: a CLICKHOUSE_URL that parses but names an
  # invalid database identifier makes the migration URL parse throw. It is caught
  # on the same non-fatal path, so the deploy task returns and the pod boots
  # (queries stay fail-closed) rather than crashing.
  @unit
  Scenario: An unparsable ClickHouse database name does not crash boot
    Given a CLICKHOUSE_URL that parses but whose database is an invalid identifier
    When the LangWatchQL provisioning task runs
    Then the task completes without throwing and the failure is logged

  # ---------------------------------------------------------------------------
  # Coding-agent gaps (#8085): scoping, discovery and identity from the caller's
  # point of view, regrouped so every e2e user story leads its own Rule block.
  # ---------------------------------------------------------------------------

  Rule: Query across every project the key can read

    @e2e @unimplemented
    Scenario: Query across every project the key can read
      Given a user with an API key with access to several projects
      When they run a query without naming a project
      Then they get rows from all of those projects

    # The database-side proof of the same behaviour: the tenant capability now
    # carries a SET of the caller's per-project key hashes, and the row policy
    # admits every tenant an in-set hash maps to.
    @integration
    Scenario: The tenant capability set admits every project the key can read
      Given the restricted identity carries a key-hash set for tenant-a and tenant-b
      When it selects from a LangWatchQL table
      Then rows from tenant-a and tenant-b are both returned
      And no row of a tenant whose hash is outside the set is returned

    @unit
    Scenario: The tenant capability is the sorted set of the caller's project key hashes
      Given the LangWatchQL secrets of the projects a key can read
      When the tenant capability set is derived
      Then it is the comma-joined, sorted, deduplicated hash of each secret
      And an empty project set derives the empty capability that reads zero rows

    @unit
    Scenario: The readable project set is every project the key grants analytics:view on
      Given an authenticated API key and the projects in its scope
      When the readable project set is resolved
      Then it holds exactly the projects the key grants analytics:view on
      And a project whose analytics:view permission is withheld is excluded
      And a person's key excludes other members' personal projects, unless overseer access is on, that person is an overseer who made the key, and it holds analytics:view there (query-params.feature, QP09d and QP09g)
      And a project API key resolves to exactly its own project

    @unit
    Scenario: The query door resolves any key to its readable-project scope
      Given the query door has authenticated a caller's API key
      When it resolves the caller's query scope
      Then a project key passes exactly its own project to the service
      And an organization key passes the union of its analytics:view projects
      And a key with the permission on no project passes an empty scope, which reads zero rows

    # Advisory, never a refusal: a key that can read several projects gets the
    # union of their rows unless the query narrows to one, so a result spanning
    # more than one is flagged with the count for a caller who did not mean to
    # aggregate across them. Computed from the returned rows, only when the
    # project column was selected.
    @unit
    Scenario: A result spanning several projects carries a diagnostic naming the count
      Given a query result carrying the project column with rows from more than one project
      When the diagnostics are computed
      Then a MULTI_PROJECT_RESULT diagnostic names how many projects contributed
      And a result confined to one project, or one that did not select the project column, carries no such diagnostic

    @unit
    Scenario: The query docs describe the any-key scope rule and how to narrow to one project
      Given docs/api-reference/query/overview.mdx
      When the Authentication section is read
      Then it states any key reaches every project it holds analytics:view on
      And it states narrowing to one project is done with WHERE TenantId = '<project id>' inside the statement
      And it documents the MULTI_PROJECT_RESULT diagnostic
      And it no longer documents the retired X-Project-Id header or project_scope_required

    @unit
    Scenario: The OpenAPI descriptions for both query routes name the any-key scope rule
      Given the generated OpenAPI document for POST /api/v1/query and GET /api/v1/query/schema
      When each door's description is read
      Then it names analytics:view and the organization-key rule
      And it no longer names X-Project-Id or project_scope_required

  Rule: Narrow to one project inside the query

    @e2e @unimplemented
    Scenario: Narrow to one project inside the query
      Given a user with an API key with access to several projects
      When they run a query that filters to one project
      Then they get rows from that project only

    @integration
    Scenario: A key-hash set of one admits exactly that project
      Given the restricted identity carries a key-hash set holding only tenant-a
      When it selects from a LangWatchQL table
      Then every returned row belongs to tenant-a
      And no row of tenant-b is returned

    @unit
    Scenario: Every view publishes a project identifier column to filter on
      Given the LangWatchQL schema for a fully permitted caller
      When each published view's columns are inspected
      Then every view lists a TenantId column
      And that column is ungated and available
      And it is included in the view's join keys

  Rule: Never see a project the key cannot read

    @e2e @unimplemented
    Scenario: Never see a project the key cannot read
      Given a user with an API key with no access to project X
      When they run a query that names project X
      Then they get no rows from project X

    @integration
    Scenario: A hash outside the key-hash set never contributes rows
      Given the restricted identity carries a key-hash set that omits tenant-b
      When it selects from a LangWatchQL table
      Then no row of tenant-b is returned
      And an empty key-hash set returns zero rows

    # The join-key proof: a per-table row policy scoping each side in
    # isolation is not the same claim as the JOIN's combined result staying
    # inside the set, since a join is two reads that could disagree.
    @integration
    Scenario: A join across two views stays inside the key's project set
      Given the restricted identity carries a key-hash set for tenant-a and tenant-b
      When it joins two LangWatchQL tables on their declared join key
      Then both sides of the join return only rows for tenant-a and tenant-b
      And no row of a tenant outside the set is returned
      And a key-hash set holding only tenant-a narrows both sides of the join to tenant-a alone

    @unit
    Scenario: The query door redacts content to the strictest protection across the readable set
      Given a key that reads several projects with differing content protections
      When the query door resolves the caller's content protections
      Then a content category is offered only when every readable project grants it
      And an empty readable set offers no content

    # Explicit narrowing (the CLI's --project): the body names one project and the
    # run reads that project alone. Without it the run keeps the whole readable set.
    @unit
    Scenario: A run naming no project keeps the key's whole readable scope
      Given an organization key that reads several projects
      When it runs a statement whose body names no projectId
      Then the run spans every project the key holds analytics:view on
      And it is redacted by the strictest protection across them

    @unit
    Scenario: A run naming a project reads only that project, under its own protections
      Given an organization key that reads several projects with differing content protections
      When it runs a statement whose body names one of them as projectId
      Then the run reads that project's rows alone
      And it is redacted by that project's own protections, never another project's

    @unit
    Scenario: A run naming a project the key cannot read is refused as not found
      Given a key and a projectId it holds no analytics:view on, outside its organization, or that does not exist
      When it runs a statement naming that projectId
      Then the run is refused with project_not_found before the statement reaches the engine
      And the refusal is the same whichever of those it was, so it reveals nothing about the project
      And a legacy project key naming any project but its own is refused the same way

    @unit
    Scenario: The run door publishes projectId as the way to narrow a run to one project
      Given the generated OpenAPI document for POST /api/v1/query
      When its request body and description are read
      Then the body accepts an optional projectId
      And the description says a run without it spans every readable project and names the project_not_found refusal

  Rule: Discover what I can ask

    @e2e @unimplemented
    Scenario: Discover what I can ask
      Given a user with an API key with access to at least one project
      When they ask what views, columns and functions exist
      Then they get an answer they can use without reading the docs

    @integration
    Scenario: The schema endpoint publishes the allowed function names
      Given an authenticated API client
      When it calls the schema discovery endpoint
      Then the response includes functions as a sorted array
      And that array equals the function allowlist the validator enforces

    @unit
    Scenario: The published OpenAPI schema for the schema endpoint declares the functions field
      Given the OpenAPI schema for GET /api/v1/query/schema
      Then it declares a functions field typed as an array of strings

  Rule: Ask who the key is and what it can reach

    @e2e @unimplemented
    Scenario: Ask who the key is and what it can reach
      Given a user with an API key
      When they query for the key's owner and scope
      Then they get the user, organization, projects and permissions the key carries

  Rule: Read the limits that apply to me in the guide

    @unit
    Scenario: The guide's limits table carries the shipped resource limits and the statement length
      Given docs/features/langwatchql/limits-and-cost.mdx
      Then its limits table states each default resource limit and the maximum statement length the code enforces

    @unit
    Scenario: The guide's per-plan rate table carries each plan's queries per minute
      Given docs/features/langwatchql/limits-and-cost.mdx
      Then its rate table states the lwqlPerMinute bound of each tier, with monthly Launch on the free bound, annual Launch on the paid bound and self-hosted open source on the enterprise bound

    @unit
    Scenario: The guide's extraction function page carries the key cap of each kind of key
      Given docs/features/langwatchql/extraction-functions.mdx
      Then it states the conversation, trace, span and distinct text caps the extraction functions enforce

    @unit
    Scenario: The guide's row limit figures outside the limits table match the shipped row limit
      Given docs/features/langwatchql/limits-and-cost.mdx and docs/features/langwatchql/common-questions.mdx
      Then every row count they state for a response, and every LIMIT they add or suggest, is the shipped maximum result rows

    @unit
    Scenario: The guide's error messages and error codes are the ones the code returns
      Given docs/features/langwatchql/common-questions.mdx and the error codes table in docs/features/langwatchql/limits-and-cost.mdx
      Then each quoted error message is text the LangWatchQL validator, its error classes or the REST door produce
      And each error code in the table is a registered application error code

Feature: LangWatchQL never answers across a tenant or an instance

  As an organisation querying its data with LangWatchQL
  I want every answer to come only from my own rows, on the server that holds them
  So that no other tenant, instance or server ever sees my data or the key to it

  # ADR-200. The gate decides before any SQL runs and fails closed; ClickHouse
  # isolates tenants on the server (ADR-084). Integration scenarios run against a
  # real ClickHouse 26.8 through lwql-clickhouse-harness.ts (LWQL_CLICKHOUSE_TEST_IMAGE).

  # --- The placement gate -------------------------------------------------

  @unit
  Scenario: An organisation on the shared server is answered
    Given an organisation whose data is on the server LangWatchQL is provisioned on
    When it runs a LangWatchQL query
    Then the gate lets the query through to the executor

  @unit
  Scenario: A routed organisation whose server is provisioned is answered on its own server
    Given an organisation whose data is on its own ClickHouse
    And that server holds the access model, as its own reader login finds it
    When it runs a LangWatchQL query, a pass, or a run's validation
    Then the gate lets it through and the statement runs on that server as the organisation's derived reader
    And the shared server's answer is never taken for the private one, even at the same origin

  @unit
  Scenario: An organisation routed to a private ClickHouse that is not provisioned is refused before any SQL runs
    Given an organisation whose data is on its own ClickHouse
    And that server refuses the reader's login or grants, or shows the reader rows with no capability
    When it runs a LangWatchQL query
    Then it is refused with error code lwql_not_provisioned
    And the executor is never called, so the shared server is never queried for it

  @unit
  Scenario: A routed organisation is refused before its routed executor is built
    Given an organisation whose data is on its own ClickHouse, not provisioned
    When it runs a LangWatchQL query, a pass, or a run's validation
    Then it is refused with error code lwql_not_provisioned
    And no executor is built for its ClickHouse to run a statement, so no statement reaches it

  @unit
  Scenario: A private server that cannot be probed refuses rather than falling back
    Given an organisation whose data is on its own ClickHouse
    And the gate cannot reach that server to probe it
    When it runs a LangWatchQL query
    Then it is refused with error code lwql_unavailable
    And the executor is never called

  @unit
  Scenario: A gate that cannot decide refuses rather than falling back
    Given the organisation's route cannot be read
    When it runs a LangWatchQL query
    Then it is refused with error code lwql_unavailable
    And the executor is never called

  @unit
  Scenario: A gate read that a retry can clear is refused as passing
    Given a read the gate needs meets a refused or dropped connection, Redis's closed connection, a database connection failure, a proxy's 502 or 503, a timeout, or a server that does not answer
    When it runs a LangWatchQL query
    Then it is refused lwql_unavailable marked retryable
    And the message is the refusal's own from below, or says the gate could not check right now

  @unit
  Scenario: A gate read that fails for a lasting reason is not refused as passing
    Given a read the gate needs fails because a private route variable is missing, a refusal from below lasts, or for a reason the gate does not recognise
    When it runs a LangWatchQL query
    Then it is refused lwql_unavailable not marked retryable
    And a refusal from below keeps its own message

  @unit
  Scenario: An organisation recorded private whose route is missing is refused, never shared
    Given an organisation recorded as keeping its data on its own ClickHouse
    And this process has no route variable for it, so the router resolves the shared server
    When it runs a LangWatchQL query
    Then it is refused with error code lwql_unavailable
    And the executor is never called

  @unit
  Scenario: A self-hosted install answers only once LangWatchQL is enabled and provisioned
    Given a self-hosted install whose ClickHouse has no LangWatchQL access model
    When a LangWatchQL query runs
    Then it is refused with error code lwql_not_provisioned
    And once the access model is provisioned and a worker's check has stored that answer, the same query is answered

  @unit
  Scenario: Every LangWatchQL entry point passes the gate
    Given the API, saved charts, the workbench and the CLI verbs that run LangWatchQL
    When each runs a query for an organisation routed to its own ClickHouse that is not provisioned
    Then each refuses with error code lwql_not_provisioned
    And once that server is provisioned, each answers

  # --- No provisioning writes a capability to a server a customer controls ---

  @unit
  Scenario: A routed project's key-map row is written only to the LangWatchQL server
    Given a project whose organisation is routed to its own ClickHouse
    When its key-map row is synced
    Then the row is written through the LangWatchQL admin target
    And the tenant's routed client is never asked for
    And for an organisation whose key map is pushed, the push to its own server goes through the route URL's admin, never the tenant's routed client

  @integration
  Scenario: The capability never appears in a request URL or a server log
    Given the executor runs a query for a tenant against a real ClickHouse
    When the request is sent
    Then the capability is carried in the statement body, not the URL
    And neither system.text_log nor the server log file holds the capability

  # --- Isolation on the server, as each other user sees it ----------------

  @integration
  Scenario: The restricted user never reads another tenant's rows through any system table
    Given two tenants with rows on a real ClickHouse
    When the restricted user queries system.processes, user_processes, text_log, query_thread_log, query_views_log, part_log, session_log, opentelemetry_span_log and asynchronous_insert_log
    Then each is refused

  # ClickHouse 26.8 grants every user its own system.user_query_log, and REVOKE cannot take it
  # back; every tenant shares the restricted user, so a policy admitting no row hides it (ADR-272).
  @unit
  Scenario: Both emitters hide the restricted user's query log under a policy of its own
    Given the access model rendered as DDL and as users.d, with and without the app reader
    Then the restricted user carries a row policy admitting no row on system.user_query_log, and no grant on it
    And its policy name is distinct from the app reader's, so neither replaces the other

  @integration
  Scenario: The restricted user cannot read another tenant's logged statements, even past the validator
    Given tenant B's statement, sent straight to ClickHouse as the restricted user, is in the server's query log
    When the restricted user reads system.user_query_log for tenant A
    Then it reads no row, so neither tenant B's statement text nor its log_comment is visible

  @integration
  Scenario: The query condition cache never carries one tenant's result into another's
    Given two tenants with rows, and a query condition cache the restricted user can never turn on
    When tenant A runs a filtered query and tenant B runs the same SQL
    Then tenant B's count equals its count with the cache off
    And tenant A never sees tenant B's rows

  @integration
  Scenario: The restricted user gets only what it is granted: no cache, no dictionary, no table function, and a revoked key reads nothing at once
    Given the restricted user, whose profile pins the query and condition caches and introspection off
    When it sets either cache on, or the server's default profile turns the result cache on
    Then the setting is refused, and each tenant gets its own count with nothing cached
    And its grants are exactly the LangWatchQL tables, so dictGet, remote, url, file and s3 are refused
    And a key whose key-map row is deleted reads nothing on the very next query

  @integration
  Scenario: The named collection's keys cannot be redirected
    Given a user allowed to use the lwql_postgres collection but not to read its secrets
    When it creates a PostgreSQL table or calls postgresql() on the collection with another host
    Then both are refused, so the PostgreSQL login is never sent anywhere else

  @integration
  Scenario: A user with no row policy is the boundary, and it is documented
    Given a ClickHouse user granted the source database without a row policy
    When it reads the source tables and a PostgreSQL engine table
    Then it reads every tenant's rows
    And the access-model docs say that only the restricted identity is isolated

  @integration
  Scenario: One hash mapped to two tenants reads nothing
    Given a key-map hash bound to two tenants
    When the restricted user queries with that hash
    Then it reads zero rows

  # --- An organisation's own reader on its private ClickHouse -------------
  # The reader is loaded from the users.d file the render task writes, as infra mounts it, over
  # the views the private upgrade creates; no statement creates it. Its key map reads the
  # organisation's scoped project keys through lwql_postgres. Real ClickHouse 26.8 and
  # PostgreSQL 17.

  @integration
  Scenario: The private reader is loaded from the users.d file the render task writes
    Given the render task has written users.d/lwql-access.yaml for the first organisation's reader
    And that file is mounted in the private ClickHouse's users.d before the upgrade converges the server
    When the server reloads its configuration
    Then it holds the reader, its settings profile and every row policy in the users_xml store
    And the mounted file is byte for byte the one the render task wrote
    And no statement creates, alters or grants for the reader, so every scenario below runs against the file

  @integration
  Scenario: The private reader sees only its own organisation's tenants
    Given a private ClickHouse holding the rows of two tenants in two organisations
    And the first organisation's reader loaded from the render task's users.d file, over that server's own views
    And a lwql_postgres collection that signs in as the first organisation's PostgreSQL login
    When the reader signs in with the password whose sha256 the file holds, carrying its own project's key hash
    Then it reads every row of its own tenant and none of the other tenant's
    And the server grants and polices exactly the objects the definition names

  @integration
  Scenario: The private reader with no key setting reads nothing
    Given the private reader and rows of both tenants on its server
    When it queries with no tenant setting, or an empty one
    Then it reads zero rows, never all rows

  @integration
  Scenario: The private reader with a wrong key hash reads nothing
    Given the private reader and rows of both tenants on its server
    When it queries with a hash no project holds, or the hash the shared server's key map holds for its own tenant
    Then it reads zero rows

  @integration
  Scenario: The private reader with another organisation's key hash reads nothing
    Given the second organisation's project key hash, which that organisation's PostgreSQL login resolves to its tenant
    And that tenant's rows are on the first organisation's private ClickHouse
    When the first organisation's reader queries with that hash
    Then it reads zero rows, as its scoped project keys never show another organisation's project

  @integration
  Scenario: The private reader cannot read a table, view or column outside its grants
    Given the private reader
    When it reads a table of its database it is not granted, a view created there after its grants, or a column of a granted table outside its grant
    Then each is refused as access denied

  @integration
  Scenario: The private reader holds SELECT grants only
    Given the private reader converged from its definition
    When its grants are listed
    Then every one is a SELECT on its own database
    And none is ALL, INSERT, POSTGRES, SOURCES or NAMED COLLECTION, and it holds no role
    And postgresql() over lwql_postgres is refused for it

  @integration
  Scenario: Detaching a private reader's row policy makes the other tenant's rows visible
    Given the private reader carrying its own project's key hash
    When its users.d file is rewritten without the row policy on a source table holding both tenants' rows, and the server reloads it
    Then the other tenant's rows become visible to it
    And mounting the rendered file again hides them

  # --- Many organisations on one placement --------------------------------
  # A placement is one managed database that many organisations share, named by the label each
  # organisation is stored with. Its PostgreSQL login holds the role of the placement, and every
  # scoped copy admits the rows of the organisations with that label. Which of those rows one run
  # reads is decided on ClickHouse, by the key hash.

  @integration
  Scenario: Organisations on one placement each read only their own PostgreSQL rows
    Given two organisations on a placement and a third elsewhere, each with rows in a PostgreSQL dataset
    When each organisation's project runs a LangWatchQL query over the dataset
    Then each sees only its own rows
    And an aggregate counts only its own rows
    And with no key hash, the third organisation's or an unknown one it sees none
    And naming the other organisation's project shows nothing

  @integration
  Scenario: A placement's PostgreSQL login sees the organisations on it and no other
    Given two organisations on a placement and a third elsewhere
    When the placement's login reads every scoped copy in PostgreSQL directly
    Then it sees the rows of both organisations on the placement and none of the third
    And a login of another placement sees none of them
    And a login of one organisation sees that organisation's rows alone, as before

  @integration
  Scenario: Joining or leaving a placement counts on the next query
    Given a placement's login that sees an organisation's rows
    When the organisation's label is taken away
    Then the login's next query sees none of its rows
    And it sees them again once the label is back

  @unit
  Scenario: A placement is judged by the key of an organisation on it
    Given a placement whose key map comes from PostgreSQL
    When the gate asks whether its access model is in place
    Then a project of the run's own organisation is looked for in the key map
    And the placement is refused where that project has no key row

  # --- A key map pushed to a customer-run ClickHouse ----------------------
  # ADR-200. A customer-run server cannot reach LangWatch's PostgreSQL, so an organisation marked
  # LWQL_PRIVATE_KEY_MAP__<label>__<organizationId>=pushed has its key rows (a project id and an
  # organisation-bound hash) pushed to a local lwql_project_keys by the analytics worker, insert
  # only. Unset or "postgres" keeps the PostgreSQL-engine key map ("postgres mode"). Every run on a
  # pushed server carries one cross-joined key-map check; a gap is a named refusal, never empty.
  # On a managed server "local" keeps a copy of the PostgreSQL key rows in lwql_project_keys_local,
  # which the upgrade fills and a run completes, so a run over ClickHouse alone opens no connection
  # to PostgreSQL.

  # --- Mode ---
  @unit
  Scenario Outline: The key map mode is read from the organisation's own variable, case-sensitively
    Given LWQL_PRIVATE_KEY_MAP__label__<org> is "<value>" and the organisation has a private route
    When the upgrade, a reconcile and a query run for that organisation
    Then <key map>, <push> and <query>
    Examples:
      | value    | key map                                        | push                         | query                                   |
      | pushed   | lwql_project_keys is a local MergeTree table   | the reconcile writes rows    | the query answers                       |
      | postgres | lwql_project_keys is a PostgreSQL-engine table | no reconcile writes anything | the query answers                       |
      | (unset)  | lwql_project_keys is a PostgreSQL-engine table | no reconcile writes anything | the query answers                       |
      | local    | lwql_project_keys_local copies the PostgreSQL rows | no reconcile writes anything | the query answers on a managed server |
      | Pushed   | no statement runs on the server                | no reconcile writes anything | the query is refused lwql_unavailable   |
      | push     | no statement runs on the server                | no reconcile writes anything | the query is refused lwql_unavailable   |
      | (blank)  | no statement runs on the server                | no reconcile writes anything | the query is refused lwql_unavailable   |

  @unit
  Scenario: Two key map variables naming one organisation refuse it everywhere
    Given LWQL_PRIVATE_KEY_MAP__a__<org> is "pushed" and LWQL_PRIVATE_KEY_MAP__b__<org> is "pushed"
    When the upgrade, a reconcile and a query run for that organisation
    Then no statement runs on its server, no reconcile writes anything, the query is refused lwql_unavailable
    And a warning names both variables, never their values, and every other organisation is unaffected

  @unit
  Scenario: A placement of many organisations cannot have a pushed key map
    Given a placement's key map variable is "pushed", so no push would find a project of its own to write
    When the upgrade and a query run
    Then no statement runs on its server, the query is refused lwql_unavailable, and a warning names the variable

  @unit
  Scenario: A key map variable naming no organisation, or one with no route, is ignored with a warning
    Given a variable whose organisation id is empty or starts with "_", or "pushed" for an organisation with no private route
    When the upgrade and a query run
    Then every organisation's key map, push and query are as with the variable absent, and a warning names the variable, never its value

  # --- Provisioning ---
  @integration
  Scenario: The upgrade provisions a pushed server on a non-Replicated database that cannot reach LangWatch's PostgreSQL
    Given a single-host private ClickHouse 26.8 whose database uses the Atomic engine, with no lwql_postgres collection and no network path to PostgreSQL, its organisation pushed
    When the upgrade converges it
    Then system.tables shows lwql_project_keys with engine MergeTree, no table uses the PostgreSQL engine, and no "provisioning stopped" warning is logged

  @integration
  Scenario: A pushed key map on a Replicated database is replicated
    Given a pushed organisation's server with two replicas and a Replicated database
    When the upgrade converges it and a reconcile writes through one replica
    Then lwql_project_keys is a ReplicatedMergeTree table listed in system.replicas, and both replicas hold every row

  @integration
  Scenario: A plain MergeTree key map left on a Replicated database is replaced
    Given a pushed server whose Replicated database holds lwql_project_keys as a plain MergeTree
    When the upgrade converges it and a reconcile runs
    Then lwql_project_keys is a ReplicatedMergeTree table, both replicas hold every row, and the reader's policies still apply

  @integration
  Scenario: A server switched from postgres to pushed gets a local key map with its policies intact
    Given lwql_project_keys on that server is a PostgreSQL-engine table carrying the reader's self-policy
    When the upgrade converges it as pushed and a reconcile runs
    Then system.tables shows lwql_project_keys with a MergeTree-family engine
    And system.row_policies still lists the reader's self-policy on lwql_project_keys and the tenant policy on every view
    And the reader reads its own tenant's rows and none of a second project's

  # --- Reconcile ---
  @unit
  Scenario: A reconcile inserts every live project's missing row and deletes nothing
    Given an organisation with 1,205 live projects over three pages, its governance project, an archived project B, an aggregate C with no key, and the table holding B's row and a row for live project A under a different hash
    When the organisation is reconciled
    Then every live project and the governance project has its organisation-bound row, A gains its correct row, and B's and A's old rows remain
    And C has no row, and the reconcile's log names C's id as skipped for having no key

  @unit
  Scenario: A project archived while its organisation's projects are paged is never skipped
    Given a project archived between two pages of the reconcile's read
    Then every project still live at the end of the read has its row

  @unit
  Scenario: A pushed row carries a project id and an organisation-bound hash only
    When a reconcile writes project A's row
    Then the table's columns are exactly TenantId and KeyHash
    And A's KeyHash equals the lower-case hex sha256 of "lwql:org:v1:" + the organisation id + ":" + A's lwqlKey, and differs from sha256 of A's lwqlKey
    And no statement, setting or log line of the push holds lwqlKey, an API key, the route URL or a 64-hex value

  @integration
  Scenario: A re-insert after the customer deletes a row is not deduplicated away
    Given A's row was pushed and then deleted by the server's admin
    When the next reconcile runs
    Then A's row is present again

  @unit
  Scenario: Overlapping reconciles of one organisation leave a correct map
    Given two reconciles of one organisation run at once
    Then every live project has at least one correct row and checked runs answer

  @unit
  Scenario: The reconvergence schedule pushes only the organisations in pushed mode
    Given organisations A and B in pushed mode, C in postgres mode, and D with an unreadable mode value
    When the 5-minute schedule fires
    Then A and B each get one push, keyed by organisation and slot, with failures warned
    And C and D get none, and a push that fails for A does not stop B's

  @unit
  Scenario: A read-back past its limit stops the reconcile by name and writes nothing
    Given the table holds more rows for the organisation's tenants than twice its projects
    When the organisation is reconciled
    Then the reconcile stops with LwqlPushedKeyMapReadBackLimitError naming the organisation id, inserts no row, and reads no more rows than the limit

  @unit
  Scenario: A foreign read past its limit stops the reconcile by name and writes nothing
    Given the table holds more tenants outside the organisation's live projects than the foreign read's limit
    When the organisation is reconciled
    Then the reconcile stops with LwqlForeignTenantLimitError naming the organisation id, inserts no row, and reads no more pages than the limit

  @unit
  Scenario: A row naming another organisation's project refuses only the organisation being pushed
    Given organisation B is placed by the router on another server
    And organisation A's server holds a row whose tenant is one of B's projects
    When A is reconciled
    Then no row is deleted, A's runs are refused lwql_unavailable with a message containing "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse holds a project of another organisation. Contact LangWatch support.", B's runs still answer, and the log names B's id

  @unit
  Scenario: A row naming a project of an organisation placed on the same server and database refuses both
    Given organisation B is placed by the router on the same origin and database as A
    And A's server holds a row whose tenant is one of B's projects
    When A is reconciled
    Then both A's and B's runs are refused lwql_unavailable with a message containing "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse holds a project of another organisation. Contact LangWatch support.", and no row is deleted

  @unit @integration
  Scenario: A foreign project is found however many of the organisation's own archived projects the key map holds
    Given organisation A's server holds rows for more of A's archived projects than one page of the foreign read
    And one row naming organisation B's project, whose id sorts after every one of them
    When A is reconciled
    Then the reconcile reads every page, resolving each page's owners in one lookup
    And A is marked so its runs are refused lwql_unavailable, and no row is deleted

  @unit
  Scenario: Clearing a conflict holds only once the foreign row is gone
    Given organisation A is refused for a row naming organisation B's project on A's server
    When the clear task runs while that row is still present
    Then the next reconcile, within 5 minutes 30 seconds, writes A's conflict marker again and A's runs are refused again
    When the row is deleted and then the clear task runs
    Then A's runs answer, and still answer after the next reconcile

  # The key-map check raises one error for a missing row and a conflicting one, so the run
  # cannot tell them apart; the push marks a conflict on its next write, at most 5 minutes on.
  @unit
  Scenario: A conflict the push has not marked yet reads as passing until it is marked
    Given a pushed organisation whose key map holds a conflicting row no push has marked yet
    When a run executes for it
    Then it is refused lwql_unavailable marked retryable, as a missing row is
    And once the push marks the conflict, the run is refused before any SQL, not marked retryable

  @unit
  Scenario: A conflict marker that cannot be read refuses the run before any SQL
    Given a pushed organisation and analytics' Redis refusing reads
    When a run executes for it
    Then it is refused lwql_unavailable and the executor is never called

  @unit
  Scenario: An event-driven reconcile that fails throws for retry; a periodic one warns
    Given the admin login is refused, the request times out, or the route was removed after the intent was enqueued
    When the event-driven and the periodic reconcile run
    Then the event-driven reconcile throws and the outbox retries it, the periodic one logs a warning with the organisation id only and returns
    And a second organisation's reconcile in the same window completes, and neither the shared server nor the tenant's routed client receives a write

  # --- Capability and the key-map check ---
  @unit
  Scenario: The executor sends a pushed server organisation-bound hashes
    Given a run over two projects of a pushed organisation
    Then the capability is their organisation-bound hashes, and a shared-server or postgres-mode run is unchanged

  @unit
  Scenario: The key-map check is added in one place, and only where the server holds key rows
    When withTenantCapability builds a run for a pushed, a local, a postgres-mode and a shared placement
    Then only the pushed and the local run carry the cross-join check, lwql_guard_count is bound to the number of hashes in the capability and the project ids as an array parameter, and no other code builds it

  @unit
  Scenario: A caller's parameter named like the key-map check's is refused on a pushed placement
    When a pushed run's statement declares, or its caller supplies, lwql_guard_count or lwql_guard_projects
    Then it is refused lwql_invalid_query before any SQL runs, never answered with the check's value in its place

  @unit
  Scenario: A caller's own throwIf is refused by the validator
    When a member's statement calls throwIf
    Then it is refused as a function that cannot be used, before any SQL runs

  @integration
  Scenario: An organisation-bound hash reads nothing on the shared server or another organisation's server
    When the shared restricted user, or a second organisation's reader, queries with it
    Then it reads zero rows

  @integration
  Scenario: A pushed organisation's dashboards answer from its own server
    Given a pushed organisation reconciled on a server with no path to PostgreSQL
    When a member opens a dashboard over traces
    Then the panels show that organisation's rows from its own server and nothing from the shared server

  @integration
  Scenario: The key-map check keeps a run's rows and their order under a total ORDER BY
    Given covered runs whose outer ORDER BY is total (ties broken by a unique column): with LIMIT, WITH, GROUP BY, WITH TOTALS, duplicate column names, a UNION ALL under an outer ORDER BY, and the pass wrapper, at max_threads 1 and 4
    Then each returns byte-identical output to the same run without the check

  @integration
  Scenario: A result column may carry any name, a wrapper's own included
    Given a statement whose result column is named like the subquery a wrapper around it reads, as text, a number, a list, a map or a tuple with a TraceId field
    When it runs with the key-map check, and inside each pass wrapper
    Then every column comes back under its own name with its own value
    And the wrapper keeps its usual text for a statement that holds none of its names

  @integration
  Scenario: A run whose rows the row policy filters out entirely is refused, never answered empty
    Given a pushed server where project B's key row is missing, or B's hash is also bound to another tenant
    When a run over B lists B's trace rows, so the row policy leaves the statement no row at all
    Then it is refused lwql_unavailable with a message containing "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover every project in the query, or holds a row that conflicts with it. If this persists, contact LangWatch support.", not answered with zero rows

  @integration
  Scenario: An uncovered run that would be empty anyway is refused
    Given a pushed server where the run's project has no key row and no traces
    When the run executes
    Then it is refused lwql_unavailable, and a run with an empty capability still reads zero rows

  @integration
  Scenario: The key-map check throws before any row streams
    Given an uncovered run over a statement that would stream 300,000 rows
    When the run executes
    Then the caller receives no data row before the refusal

  @integration
  Scenario: A run whose key map is missing or partial is refused, never answered empty
    Given a pushed server where the run's project has no row, or the push stopped halfway
    When an aggregate run over the organisation's projects executes
    Then it is refused lwql_unavailable with a message containing "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover every project in the query, or holds a row that conflicts with it. If this persists, contact LangWatch support.", and returns no rows

  @integration
  Scenario: The key-map check reads the key map of the replica that answers
    Given two replicas with fetches stopped on one, and a new project's row inserted on the other
    When a run over the new project executes on each replica
    Then the lagging replica refuses lwql_unavailable and the up-to-date replica answers

  @integration
  Scenario: A reconcile completes and runs answer with the replica the route does not name down
    Given a pushed server with two replicas, the route naming r1, and r2 stopped
    When the organisation is reconciled and a run executes through the route
    Then the reconcile completes, its rows are on r1, and the run answers from r1

  @integration
  Scenario: A tampered key map is refused, never widened
    Given the run's hash is also mapped to a second tenant, or mapped to a project outside the run, or two hashes map to one project
    When the run executes
    Then it is refused lwql_unavailable and reads no other project's rows

  @integration
  Scenario: Switching a customer-run server back to postgres refuses rather than answering empty
    Given a customer-run server holding a pushed key map, on a release that reads the mode
    When the organisation's variable is unset and a run executes
    Then the gate probes afresh and refuses lwql_not_provisioned, and setting it back to pushed answers again with no new push

  @unit
  Scenario: A postgres-mode organisation with no live project is answered as today
    Given a postgres-mode private organisation with zero live projects
    When the gate probes it and a run executes
    Then the probe skips the key-row read and admits it as before, and the run reads zero rows with no refusal

  @integration
  Scenario: An older release after the runbook's rollback step refuses rather than answering empty
    Given a pushed organisation whose mode is unset and whose reader password variable is removed
    When a release that predates the mode runs a query for it
    Then the reader cannot sign in and the run is refused lwql_not_provisioned

  @unit
  Scenario: A run while the link is down is refused unavailable
    Given the route's server does not answer
    When a run executes
    Then it is refused lwql_unavailable and nothing is written anywhere

  # --- Local copy of the key rows (managed servers) ---
  @unit
  Scenario: A local key map is for a managed server only
    Given "local" for an organisation whose server is self-run
    When the upgrade and a query run
    Then no statement runs on its server, the query is refused lwql_unavailable, and a warning names the variable

  @unit
  Scenario: A run on a local key map carries the plain hashes and the key-map check
    When a run is placed on a server with a local key map
    Then it carries the hashes of a postgres-mode run and the check over lwql_project_keys_local, read with FINAL
    And it may read the PostgreSQL-resident datasets

  @integration
  Scenario: Organisations on one placement each read only their own rows through a local key map
    Given a placement of two organisations with a local key map, and a third organisation elsewhere
    When a project of each runs a query over ClickHouse rows and over a PostgreSQL dataset
    Then it reads its own rows alone, whatever project the statement names
    And the hash of the third organisation, an unknown hash or no hash reads no row

  @integration
  Scenario: The first run of a new project copies its key row
    Given a project made after the upgrade filled the local key map
    When its first query runs
    Then it is answered with the project's rows, and the key map holds one row for it

  @integration
  Scenario: A changed key replaces the old key row
    Given a local key map with a project's row, and then a new LangWatchQL key for that project
    When a run with the new key executes
    Then it is answered, and the old key's hash reads nothing

  @integration
  Scenario: Processes that copy one project at the same time leave one row
    When several processes copy the same new project at once
    Then the key map holds exactly one row for it and every one of their runs is answered

  @unit
  Scenario: Runs that wait for one project share one copy
    Given a copy of a new project's key row is running
    When more runs over that project and one over another new project arrive
    Then the first project is not asked for again, and the other is copied next

  @unit
  Scenario: A project that PostgreSQL does not know is asked for once in a while, not on every run
    Given a project that has no key row in PostgreSQL
    When many runs name it within a few seconds
    Then PostgreSQL is asked once, every run is refused lwql_unavailable, and a later run asks again

  @unit
  Scenario: A run waits for a replica that has not received the copied row yet
    Given a copy that finished, and a replica that lacks the row for a moment
    When the run is sent again
    Then it is answered once the replica has the row, and refused as retryable if that takes too long

  @integration
  Scenario: A copy that cannot read PostgreSQL refuses the run, never answers it empty
    Given a new project and a PostgreSQL that refuses the server's login
    When its first query runs
    Then it is refused lwql_unavailable as retryable
    And a project that already has a row still reads its ClickHouse rows

  # --- PostgreSQL-resident datasets ---
  @unit
  Scenario Outline: A pushed organisation's statement naming a PostgreSQL-resident dataset is refused by name
    When a member of a pushed organisation runs a statement that reads annotations <as>
    Then it is refused lwql_dataset_not_on_server (422) naming annotations, before any SQL runs
    Examples:
      | as                          |
      | in its FROM clause          |
      | as the right side of a JOIN |
      | inside a CTE                |
      | inside a subquery in WHERE  |

  @unit
  Scenario: A postgres-mode organisation still reads PostgreSQL-resident datasets
    When a member of a postgres-mode private organisation runs a statement that reads annotations
    Then it answers as before

  @unit
  Scenario: The feedback source on a pushed organisation shows as not available here
    When the Flight Deck asks whether the feedback source has rows
    Then its presence is unavailable_here, not failed and not absent

  # --- Regression ---
  @unit
  Scenario: Shared and postgres-mode runs are unchanged
    Given an organisation with no key map variable
    Then its upgrade, capability and statement are as before with no key-map check, and the only addition is the probe's one key-row read

  # --- End to end, on a deployed stack -------------------------------------

  @e2e
  Scenario: On a deployed stack, each project's key reads only its own rows
    Given the chart deployed with two projects in two organisations, each with traces
    When each project's API key runs the same LangWatchQL count over traces
    Then each sees exactly its own trace count
    And a key for one project naming the other project's id is refused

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
    And once the access model is provisioned and the last answer has expired, the same query is answered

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

  # --- End to end, on a deployed stack -------------------------------------

  @e2e
  Scenario: On a deployed stack, each project's key reads only its own rows
    Given the chart deployed with two projects in two organisations, each with traces
    When each project's API key runs the same LangWatchQL count over traces
    Then each sees exactly its own trace count
    And a key for one project naming the other project's id is refused

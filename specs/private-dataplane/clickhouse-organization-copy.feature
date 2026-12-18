Feature: Moving an organization's ClickHouse data to its own server

  An organization moves from the shared ClickHouse to a server of its own in two steps. First the
  new server is staged: it gets the schema, LangWatchQL provisioning and a copy of the
  organization's rows, while every request and job still reads and writes the shared server.
  Then the route goes live and the organization's statements go to the new server.

  A staged server is named by CLICKHOUSE_STAGED_URL__<label>__<orgId>=<connectionUrl>, beside the
  live family CLICKHOUSE_URL__<label>__<orgId>. Going live renames the variable.

  The copy runs on the target server: it pulls rows from the shared server with remote() or
  remoteSecure() over the native protocol, filtered to the organization's id and its project ids.
  The shared URL's credentials go into those statements only, never into a log or an error.

  Materialized views: a view's target table is not copied when the view's source table is copied.
  The target server's own view fires on every copied insert and refills it, so copying the view's
  target as well would count each row twice in a rollup. A view whose source table is not copied
  has its target copied like any other table.

  Verification counts each table on both sides after the copy, with FINAL where the engine
  collapses rows. Without --until, rows the shared server takes after the copy began show as a
  shortfall in the report, and a delta copy with --since takes them. With --until the window is
  closed, and a shortfall fails the task.

  Background:
    Given a shared ClickHouse configured via CLICKHOUSE_URL
    And the organization "org_1" with projects "project_a" and "project_b"

  # ---------------------------------------------------------------------------
  # Staged routes
  # ---------------------------------------------------------------------------

  @unit
  Scenario: A staged route is parsed apart from the live routes
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When the routing variables are parsed
    Then the staged family maps "org_1" to that server
    And the live family has no route for "org_1"

  @unit
  Scenario: The stores never route to a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server beside a shared CLICKHOUSE_URL
    When the process opens its stores
    Then the clickhouse member has no private route for "org_1"

  @unit
  Scenario: Migrations reach a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When the clickhouse-migrate task resolves its endpoints
    Then the staged server is among the endpoints it migrates
    And it is not among the private endpoints the upgrade runner and routing read

  @unit
  Scenario: A broken staged route never blocks live maintenance
    Given two staged variables name "org_1" beside a live private route for another organization
    When the upgrade runner or LangWatchQL provisioning resolves its live endpoints
    Then the shared server and the live private route resolve as before
    And only the staged family is skipped

  @unit
  Scenario: LangWatchQL provisioning reaches a staged server
    Given CLICKHOUSE_STAGED_URL__acme__org_1 names a server
    When LangWatchQL provisioning lists its private targets
    Then the staged server is among them

  # ---------------------------------------------------------------------------
  # Planning the copy
  # ---------------------------------------------------------------------------

  @unit
  Scenario: The copy plan reads each table's fate from the catalogue
    Given the shared database holds tenant tables, a materialized view and its target table
    When the copy is planned
    Then each table with a tenant column is copied
    And the materialized view itself is skipped
    And the view's target table is refilled by the view, not copied
    And goose's history and the LangWatchQL key map are skipped

  @unit
  Scenario: A view whose source table is not copied has its target copied
    Given a materialized view reading a table with no tenant column
    When the copy is planned
    Then the view's target table is copied

  @unit
  Scenario: A windowed copy filters each table by its write-time column
    Given a copy window with --since and --until
    When the copy is planned
    Then each copied table is filtered by the first write-time column it has

  @unit
  Scenario: A windowed copy refuses a table it cannot window and cannot repeat
    Given a copy window and a table with no write-time column that does not collapse repeats
    When the copy is planned
    Then that table is refused, telling the operator to copy it in full while its writes are paused
    And --exclude <table> leaves it out of the copy instead

  @unit
  Scenario: The target comes from the staged route, or the live one after cut-over
    Given CLICKHOUSE_STAGED_URL__acme__org_1 or CLICKHOUSE_URL__acme__org_1 names the target
    When the copy resolves its endpoints for "org_1" under the label "acme"
    Then it copies to that server
    And it refuses when both are set, when neither is, or when the target is the shared server

  @unit
  Scenario: The task is a dry run unless told otherwise
    Given clickhouse-copy-organization --org org_1 --label acme
    When the arguments are parsed
    Then it is a dry run
    And --dry-run=false makes it write

  # ---------------------------------------------------------------------------
  # Copying
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A dry run prints the plan and writes nothing
    Given a migrated source database holding rows for "org_1" and another organization
    And a migrated, empty target database
    When the copy runs as a dry run
    Then each copied table reports the source rows it would copy
    And the target holds no rows

  @integration
  Scenario: The copy moves only the organization's rows and verifies them
    Given a migrated source database holding rows for "org_1" and another organization
    And a migrated, empty target database
    When the copy runs
    Then the target holds every "org_1" row of each copied table and none of the other organization's
    And each copied table reports a matching row count
    And a view's target table on the target is refilled from the copied rows, once

  @integration
  Scenario: A second full copy is refused before it writes
    Given a target that already holds the organization's rows in a table that does not collapse repeats
    When the copy runs again without a window
    Then it is refused before any row is written

  @integration
  Scenario: A delta copy takes only rows written inside its window
    Given rows written on the shared server after the first copy
    When the copy runs with --since set to the first copy's start
    Then it is refused while a rollup with no write-time column is left in the copy
    And with those rollups excluded the target gains those rows and nothing is counted twice

  @unit
  Scenario: The source password never reaches an error
    Given the target server rejects a copy statement and echoes it
    When the copy fails
    Then the error names the table and carries no source password

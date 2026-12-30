Feature: Chart-managed ClickHouse renders no LangWatchQL access model

  As a LangWatch operator
  I want a chart-managed ClickHouse to render none of the LangWatchQL access model
  So that the application owns it on every distribution, SQL access management
  stays enabled for the boot-time convergence, and, while
  CLICKHOUSE_SQL_ACCESS_STORAGE is off, no keeper-backed access store is needed

  # Issue #8258 / ADR-159: the application owns the LangWatchQL access model on
  # every distribution and converges it at boot over SQL. The chart-managed
  # server therefore renders none of it — no restricted user, profile, grants,
  # tenant row filters or lwql_postgres named collection — and instead keeps SQL
  # access management and named_collection_control enabled so the app's
  # convergence can create those entities. The keeper-backed scenarios here hold
  # only while CLICKHOUSE_SQL_ACCESS_STORAGE is off; with it on, the stores are
  # written as sql-access-storage.feature and ADR-259 specify. The chart's only
  # LangWatchQL job is to wire the password Secret.

  Background:
    Given the ClickHouse config renderer is initialized

  @unit
  Scenario Outline: Access management stays enabled in <mode> mode
    Given the ClickHouse config renderer runs in <mode> mode
    When it writes the server configuration
    Then the admin user can create access entities and named collections through SQL
    And the custom settings prefix is declared

    Examples:
      | mode       |
      | standalone |
      | replicated |

  @unit
  Scenario: Standalone mode writes no keeper-backed storage configuration while SQL access storage is off
    Given the ClickHouse config renderer runs in standalone mode
    And CLICKHOUSE_SQL_ACCESS_STORAGE is off
    When it writes the server configuration
    Then neither the user-directories file nor the named-collections-storage file is written

  @unit
  Scenario: No keeper-backed access or named-collection store is written while SQL access storage is off
    Given the ClickHouse config renderer runs in standalone mode and in replicated mode
    And CLICKHOUSE_SQL_ACCESS_STORAGE is off
    When it writes the server configuration
    Then no user-directories file is written in either mode
    And no named-collections-storage file is written in either mode

  @e2e
  Scenario: No replica carries a keeper-backed access or named-collection store while SQL access storage is off
    Given a clustered chart-managed ClickHouse with three replicas
    And CLICKHOUSE_SQL_ACCESS_STORAGE is off
    Then every replica reports ready
    And no replica's merged server configuration carries a replace-mode user directory, the keeper access path, or a keeper-backed named-collections store

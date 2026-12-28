Feature: clickhouse-serverless keeps SQL access entities and named collections in Keeper
  As an operator running LangWatch on chart-managed or managed ClickHouse
  I want users, roles, profiles, row policies and named collections created over SQL
  to reach every replica, with one admin user that owns that DDL
  So that one SQL path provisions access on our own servers and on a managed
  ClickHouse where only SQL from an admin user works

  # ADR-259 (dev/docs/adr/259-clickhouse-access-is-provisioned-over-sql-into-keeper.md).
  # Off by default: CLICKHOUSE_SQL_ACCESS_STORAGE turns it on.

  @unit
  Scenario: Replicated SQL access storage keeps users and named collections in Keeper
    Given CLICKHOUSE_SQL_ACCESS_STORAGE is on in replicated mode
    When the renderer writes the server configuration
    Then the user directories list users.xml, then the Keeper-replicated store, then the local directory
    And named collections are stored encrypted in Keeper

  @unit
  Scenario: Standalone SQL access storage encrypts named collections on the local disk
    Given CLICKHOUSE_SQL_ACCESS_STORAGE is on in standalone mode
    When the renderer writes the server configuration
    Then no user directory names Keeper
    And named collections are stored encrypted on the local disk

  @unit
  Scenario: The admin user runs access DDL and the default user runs none
    Given CLICKHOUSE_SQL_ACCESS_STORAGE is on
    When the renderer writes the server configuration
    Then the admin user is rendered with only its password hash, access management and named collection control
    And the admin user cannot read named collection secrets
    And the default user keeps every other right and use of the lwql_postgres collections

  @unit
  Scenario: Turning SQL access storage off removes its files
    Given the renderer ran with CLICKHOUSE_SQL_ACCESS_STORAGE on
    When it runs again with it off
    Then the user directories, named collections storage and admin user files are gone

  @unit
  Scenario: The admin user cannot share a name with a rendered user
    Given CLICKHOUSE_SQL_ACCESS_STORAGE is on
    And the LangWatchQL model renders a user with the admin user's name
    When the configuration is validated
    Then it is refused before anything is rendered

  @unit
  Scenario Outline: SQL access storage refuses an unsafe configuration: <case>
    Given CLICKHOUSE_SQL_ACCESS_STORAGE is on
    And <change>
    When the configuration is validated
    Then it is refused before anything is rendered

    Examples:
      | case                            | change                                                        |
      | default as admin                | CLICKHOUSE_ADMIN_USER is default                              |
      | no admin password file          | CLICKHOUSE_ADMIN_PASSWORD_FILE is unset                       |
      | admin shares default's password | the admin password equals the default user's password         |
      | no key file                     | CLICKHOUSE_NAMED_COLLECTIONS_KEY_FILE is unset                |
      | short key                       | the named collections key is shorter than 32 hex characters   |
      | non-hex key                     | the named collections key has a character that is not hex     |
      | relative local path             | CLICKHOUSE_LOCAL_ACCESS_PATH is a relative path               |
      | dynamic-only                    | the access file runs in dynamic-only mode with no default password |

  @integration
  Scenario: SQL access entities and named collections reach every replica without a password in any log
    Given two ClickHouse replicas configured by ch-config share one Keeper
    When the admin user creates a user and a named collection on the first replica
    Then the user logs in on the second replica
    And a rotation adds the new password before the old one is removed
    And the second replica uses the named collection
    And a replica started later reads both at boot
    And no password reaches query_log, text_log, the server log, Keeper or the data directory

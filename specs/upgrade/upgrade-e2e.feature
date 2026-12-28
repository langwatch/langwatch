# End-to-end upgrade and migration paths (rulings 2026-10-07, "upgrade quality bar"): the runner
# over real Postgres and ClickHouse databases, applying real migrations with `prisma migrate
# deploy` and goose. Each scenario gets its own databases and drops them after. ADR-173.
#
# The fixture releases: 3.20.1 creates a Postgres table and a ClickHouse table;
# 3.21.0 adds a column on each and declares one blocking data step.

Feature: The upgrade holds up end to end over live stores
  As an operator upgrading a LangWatch installation
  I want every upgrade path proven against real databases and real migration tools
  So that a deploy never leaves the installation half-migrated or open to its own inputs

  @integration
  Scenario: A fresh install from an empty database applies every migration, then a re-run is a no-op
    Given empty Postgres and ClickHouse databases
    When the upgrade for 3.21.0 runs
    Then every Prisma migration and every goose version is applied and recorded done
    And the blocking data step is recorded not-needed
    When the upgrade runs again
    Then it exits 0, applies nothing and changes no step row

  @integration
  Scenario: An installation on an older release upgrades to the next release
    Given an installation upgraded to 3.20.1
    When the upgrade for 3.21.0 runs
    Then the 3.21.0 migrations apply on both stores and the blocking data step runs once

  @integration
  Scenario: A blocking step interrupted mid-run resumes from its checkpoint
    Given a blocking data step that saves a checkpoint and is then interrupted
    When the upgrade runs again
    Then the step starts from the checkpoint it saved and finishes

  @integration
  Scenario: Two upgraders at once - one takes the lease, the other waits and reports the holder
    When two upgrades start together on the same installation
    Then exactly one applies the migrations
    And the other logs that it waits for the lease, naming the holder, then finds nothing to do

  @integration
  Scenario: A serving process with no ClickHouse refuses by name
    Given a database URL and no ClickHouse URL or route
    When the serving gate admits an api
    Then it is refused with outcome "no-clickhouse" and the refusal names "CLICKHOUSE_URL"

  @integration
  Scenario: A roster outage never takes an admitted process out of service
    Given an admitted worker whose roster writes then fail past the stale bound
    Then the gate reports it still serves
    When its roster writes succeed again
    Then the gate reports it serves

  @integration
  Scenario: A step that throws leaves the ledger consistent and the next run names the failing step
    Given a blocking data step that throws
    When the upgrade runs
    Then the run is recorded failed, the step failed with its error, nothing left running and the lease released
    When the upgrade runs again
    Then the outcome names the failing step

  @integration
  Scenario: Hostile text in a step id or description is stored verbatim and never executed
    Given a release whose step id and description carry SQL
    When the upgrade runs
    Then the ledger stores both verbatim and every ledger table still exists

  @integration
  Scenario: No log line of a full upgrade carries the database password
    Given a database URL carrying a password
    When a fresh install runs end to end
    Then no log line carries the password

  # tasks#1354: the image's own goose history reader, over a live ClickHouse.
  @integration
  Scenario: A new private ClickHouse route on a live server is caught up
    Given an installation upgraded to the image
    And an empty database on the ClickHouse configured as a private route
    When the upgrade runs again
    Then the route's database holds goose's version table and every table the image ships
    And its target rows are done
    And the log says it was caught up because it held no goose history

  @integration
  Scenario: A dropped shared ClickHouse database is recreated and caught up
    Given an installation upgraded to the image
    And its shared ClickHouse database dropped
    When the upgrade runs again
    Then the shared database is back with every table the image ships
    And its target rows are done
    And the log says it was caught up because it held no goose history

  @integration
  Scenario: A private route the release apply leaves behind is caught up by goose alone
    Given an installation upgraded to 3.20.1
    And a private route unreachable while 3.21.0 applies, answering after
    When the upgrade for 3.21.0 runs
    Then 3.21.0 applies once and Prisma does not run again
    And goose alone catches the route up to every version the image ships

  @unimplemented
  Scenario: A tampered ledger row refuses the upgrade
    Given the ledger holds a step id no release declares, or a row whose checksum drifted
    When the upgrade runs
    Then it refuses, naming the row

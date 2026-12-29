Feature: An operator can hold rewrites of stored data to a new retention period

  A saved period reaches stored data through a rewrite of the stored rows, run
  by the worker. The operator switch ops_stored_retention_rewrites_held makes
  those rewrites wait on the shared ClickHouse servers. It is on for LangWatch
  Cloud from the first start and off on a self-hosted install. An organization on
  its own ClickHouse server is never held: its older rows would expire on their
  old period while a raise waits. New data follows the setting at once either way.

  Every ask is kept and runs once the switch is off, and the settings page shows
  the scope as not applied to stored data until it has. Stored rows are not all
  kept: while a longer period waits, rows that reach their old, shorter date can
  still be deleted if automatic deletion is on, and lifting the hold does not
  bring them back. So the hold is for a short check, not for long use.

  On a table that deletes rows by date, a raise keeps every row that is not past its old date.
  It cannot keep rows already past it: a part whose rows are all past their date is dropped
  whole, and in a mixed part the overdue rows of other projects go. So keep the hold on while
  stored rows carry wrong days. By default only an update of the stored days does this. On a
  table with ttl_only_drop_parts set to 1, any update or deletion that reaches a part whose
  rows are all past their date drops it, and the hold covers raises and applies only.

  A raise runs on the period in force when it runs. An apply deletes rows, so it
  runs on the longer of the period it was asked with and the one in force: a
  shorter period saved while it waits needs its own apply. A command queued
  without the period it was asked with runs on the one in force.

  Background:
    Given an organization on a paid plan with stored data

  @unit
  Scenario: A raise or an apply waits while rewrites are held
    Given stored retention rewrites are held
    When the command to raise or apply a project's traces runs
    Then it waits five to ten minutes, as a wait the queue does not count as an attempt
    And no stored row is rewritten and no applied fact is recorded

  @unit
  Scenario: A project on its organization's own ClickHouse server is not held
    Given stored retention rewrites are held
    And the project's data is on its organization's own ClickHouse server
    When the command to raise or apply the project's traces runs
    Then its stored rows are rewritten at once

  @unit
  Scenario: A project whose ClickHouse server cannot be resolved is retried
    Given stored retention rewrites are held
    And the project's ClickHouse server cannot be resolved
    When the command to raise the project's traces runs
    Then it fails for the queue to retry, and no stored row is rewritten

  @unit
  Scenario: A held change is logged once
    Given stored retention rewrites are held
    When a waiting command asks more than once
    Then one warning names the organization, the project, the category and the shared server

  @unit
  Scenario: The server a project's rewrites land on follows its route
    Given one organization on its own ClickHouse server and one on the shared servers
    When the server of a project of each is resolved
    Then the first answers its organization and the second the shared servers

  @unit
  Scenario: A project recorded on its own server without a route is refused
    Given a project recorded on its organization's own ClickHouse server
    And the process has no route to that server
    When the server of the project is resolved
    Then it is refused rather than answered as the shared servers

  @unit
  Scenario: A switch that cannot be read holds the rewrites
    Given the switch cannot be read, whatever it answered before
    When the command to raise a project's traces runs
    Then it waits, and no stored row is rewritten

  @unit
  Scenario: A held change shows as not applied to stored data
    Given stored retention rewrites are held
    When an admin applies the organization's period to stored data
    Then the ask is accepted
    And the settings page shows the organization as not applied to stored data yet

  @unit
  Scenario: Applying one project's period directly is recorded while rewrites are held
    Given stored retention rewrites are held
    When a member applies a project's traces period to its existing data
    Then the ask is recorded for that project and category, and no stored row is rewritten

  @unit
  Scenario: A waiting apply never runs on a shorter period saved after it was asked
    Given stored retention rewrites are held
    And an admin applied the organization's 182 days to stored data
    When the organization's traces are shortened to 91 days and not applied
    And the hold is lifted
    Then the project's traces are rewritten to 182 days
    And the settings page still shows the organization as not applied to stored data

  @unit
  Scenario: An apply names the periods in force when it was asked
    Given an admin applied a project's 182 days to stored data
    And the traces are shortened to 91 days before the ask reaches the project
    When the project's command is queued
    Then it names 182 days

  @unit
  Scenario: A waiting apply runs on a longer period saved after it was asked
    Given an apply was asked with 49 days for a project that now keeps traces for 91 days
    When the apply runs
    Then the project's traces are rewritten to 91 days
    And an apply asked with keep forever still keeps the rows forever

  @unit
  Scenario: An apply queued without the period it was asked with runs on the one in force
    Given an apply that names no period
    When the apply runs
    Then the project's traces are rewritten to the period the project resolves to

  @unit
  Scenario: Rewrites are held by default on LangWatch Cloud only
    When no operator has set the switch
    Then rewrites are held on LangWatch Cloud
    And rewrites run on a self-hosted install

  @integration
  Scenario: A held raise runs once the hold is lifted
    Given stored retention rewrites are held
    And a project's traces are raised on the worker's queue
    When the raise has waited more than once
    Then it is still on its first attempt and its group is never blocked
    And once the hold is lifted, the raise applies once, on the period in force then

  @integration
  Scenario: A raise keeps every row that is not past its old date
    Given a table that deletes rows by date
    And one part holds rows of two projects, some of them already past their date
    When one of the projects is raised to a longer period
    Then every row of it that was not past its old date is kept, on the new period
    And every row of the other project that is not past its date is kept, on its own period

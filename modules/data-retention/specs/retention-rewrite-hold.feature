Feature: An operator can hold rewrites of stored data to a new retention period

  A saved period reaches stored data through a rewrite of the stored rows, run
  by the worker. The operator switch ops_stored_retention_rewrites_held makes
  those rewrites wait, on LangWatch Cloud from the first start and off on a
  self-hosted install. New data follows the setting at once either way. Nothing
  asked for is lost: a waiting rewrite runs once the switch is off, on the
  period in force at that moment, and the settings page shows the scope as not
  applied to stored data until it has.

  Background:
    Given an organization on a paid plan with stored data

  @unit
  Scenario: A raise or an apply waits while rewrites are held
    Given stored retention rewrites are held
    When the command to raise or apply a project's traces runs
    Then it waits five to ten minutes, as a wait the queue does not count as an attempt
    And no stored row is rewritten and no applied fact is recorded

  @unit
  Scenario: A switch that cannot be read holds the rewrites
    Given the switch cannot be read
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

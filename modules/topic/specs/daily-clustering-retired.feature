Feature: The daily topic clustering is retired
  The daily run of ADR-051 and the clustering calls to langevals are gone (ADR-266 decision 11).
  A project's topics come from its topic clustering evaluation (ADR-262). What earlier releases
  stored or queued for the daily run drains without a run, and an installation that skips every
  release with the daily run still moves its projects.

  @unit
  Scenario: A daily schedule an earlier release stored ends at its next wake
    Given a project whose daily clustering an earlier release scheduled
    When its next wake comes due
    Then no page is asked for and no further wake is scheduled

  @unit
  Scenario: A clustering page an earlier release queued is accepted without a run
    Given an earlier release queued a clustering page
    When the page is dispatched
    Then it is accepted, and no run and no topic is recorded

  @unit
  Scenario: Queued commands and trace milestones of the daily clustering are acknowledged
    Given commands an earlier release queued, and trace milestones it subscribed to
    When they are delivered
    Then each is acknowledged and none of them schedules a clustering run

  @unit
  Scenario: An installation that skips every release with the daily clustering still moves
    Given an installation whose projects still hold topics of the daily clustering
    When it upgrades to a release without the daily clustering
    Then the move creates each project's topic clustering evaluation and writes its history
    And nothing of the daily clustering runs

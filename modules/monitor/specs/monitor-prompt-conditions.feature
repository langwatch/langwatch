Feature: Which monitors hold tags in a judge prompt of their own
  A monitor whose saved evaluator keeps no settings runs the prompt in its own.
  Staff ask how many of those prompts hold tags that conditions would reach.

  @unit
  Scenario: A monitor's own judge prompt is counted only when it is what runs
    Given monitors with tags in their own settings, with and without a saved evaluator
    When staff ask which monitors hold tags
    Then those that run a judge on their own settings are answered with their tags per form
    And one whose evaluator or pinned version saves its own settings is left out
    And the settings recovery switch decides for an evaluator with settings at the top level of its config
    And a monitor that runs another check is left out

  @unit
  Scenario: Monitors pinned to the same deploy label share one read of its version
    Given 300 monitors pinned to a deploy label of 30 saved evaluators
    When staff ask which monitors hold tags
    Then each evaluator is read at its label once, at most 8 at the same time

  @unit
  Scenario: A page of monitors with tags reads on from the last one
    Given monitors with tags, some of which run the prompt of their saved evaluator
    When staff ask for a number of monitors after one monitor
    Then only monitors after it are read, until that many are found or none is left

  @unit
  Scenario: Every monitor with tags is answered however many there are
    Given 200,000 monitors with tags in a prompt of their own
    When staff ask for all of them at once
    Then all 200,000 are answered

  @integration
  Scenario: Monitors with tags in their own settings are read across every project
    Given an enabled and a disabled monitor with tags in their settings, and one without
    When staff read the monitors that hold tags
    Then the enabled and the disabled one are answered with their saved evaluator, and the other is not
    And they are ordered by id, and a read can start after one of them

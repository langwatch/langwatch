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

  @integration
  Scenario: Monitors with tags in their own settings are read across every project
    Given an enabled and a disabled monitor with tags in their settings, and one without
    When staff read the monitors that hold tags
    Then the enabled and the disabled one are answered with their saved evaluator, and the other is not

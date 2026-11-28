Feature: A suspension turns off the triggers of its projects
  Account suspension (ADR-209) asks automation to turn off the active triggers of the projects in
  organizations only the suspended person belongs to, through the pause path.

  @unit
  Scenario: A suspension turns off each active trigger of the named projects
    Given active, paused and report triggers in the suspended projects and another project
    When the projects' triggers are turned off
    Then each active one is turned off through the pause path and only those are counted
    And another project's trigger stays on

  @unit
  Scenario: Turning off the triggers twice changes nothing more
    Given the projects' triggers were already turned off
    When they are turned off again
    Then it answers 0 and writes nothing

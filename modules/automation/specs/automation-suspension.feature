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

  @unit
  Scenario: A report turned off without retiring its calendar entry is finished by the next run
    Given a suspension turned off a report but retiring its calendar entry failed
    When the triggers are turned off again
    Then the report's calendar entry is retired and the report is not counted again

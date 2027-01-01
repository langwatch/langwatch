Feature: Stored retention ops function
  Staff see, for every project on the platform, how many days its stored rows are kept for, beside
  the retention its organization set. Rows on fewer days than the setting are deleted too early.
  Outputs carry project ids, table names, days, dates and row counts only. The counting is the
  data-retention module's (modules/data-retention/specs/stored-retention-count.feature). ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: platform.stored_retention answers the tables whose rows differ from the setting
    Given a redeemed "ops:read" session naming "platform.stored_retention"
    And a project holds one table on its setting and one on fewer days
    When the agent calls "platform.stored_retention"
    Then only the table on fewer days is answered, with its days, setting, rows, rows past their date, oldest day and days that may be missing

  @integration
  Scenario Outline: platform.stored_retention answers the tables asked for
    Given a project holds a table on its setting, one on fewer days and one on more
    When the agent asks for "<show>"
    Then it answers <tables>

    Examples:
      | show      | tables                       |
      | shorter   | the one on fewer days        |
      | longer    | the one on more days         |
      | different | the two that differ          |
      | all       | all three                    |

  @integration
  Scenario: platform.stored_retention answers the days already gone
    Given a project's table lost days its setting still keeps, and holds no row on fewer days
    When the agent calls "platform.stored_retention"
    Then the table is answered with the number of gone days, their events, the first and the last

  @integration
  Scenario: platform.stored_retention reads the platform on from its cursor
    Given more projects exist than one answer counts
    When the agent calls it again with the cursor it was given
    Then the projects after the last one counted are counted
    And the last page has no cursor

  @integration
  Scenario: platform.stored_retention counts one project when it is named
    When the agent calls it with a project id
    Then only that project is counted

  @integration
  Scenario: platform.stored_retention answers in its time and names what it did not reach
    Given more projects exist than one answer counts, and the count does not reach every table
    When the agent calls "platform.stored_retention"
    Then the count is given twenty seconds
    And the tables it did not reach are named with their projects
    And the answer carries the tables it counted and the cursor of the next page

  @integration
  Scenario: platform.stored_retention names a table it could not read
    Given one table cannot be read
    When the agent calls "platform.stored_retention"
    Then the answer names that table as not read

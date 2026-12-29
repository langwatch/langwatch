Feature: What the stored rules drop, as counts for a staff read
  Staff ask which projects drop content before they check stored rows (ADR-202). The answer says
  which categories, at which scope and since when. A custom pattern can name a person's own
  attribute, so patterns are counted and never answered.

  @unit
  Scenario: Only organizations with a rule that drops content are named
    Given one organization whose rule drops input
    And one whose rule only restricts input to admins
    And one without a rule
    When the three are asked about
    Then only the first is named

  @unit
  Scenario: A project answers what its nearest scopes drop and the rules behind it
    Given an organization rule that drops input and output and one custom pattern
    And a project rule that keeps output
    When the project's content drops are read
    Then it drops input and one custom pattern
    And the organization rule is listed with its categories, its pattern count and its dates
    And the pattern itself is nowhere in the answer

  @unit
  Scenario: A project that drops nothing is left out
    Given an organization rule that drops input
    And a project rule that captures input
    When the project's content drops are read
    Then the project is absent

  @unit
  Scenario: A project of another organization is left out
    Given a project placed in another organization
    When its content drops are read for this organization
    Then the project is absent

  @unit
  Scenario: A stored record counts only for a field its project's rules drop
    Given stored log records and metric points, known by scope, name and the fields they hold
    When a project drops a category
    Then a record is counted when these alone show that the drop at ingest would remove a field
    And it is told apart whether a coding agent or another app sent it
    And an application's own log line is never counted

  @unit
  Scenario: A project that drops nothing has no field to look for
    Given a project that drops no category
    When the fields to look for are asked
    Then none is named

Feature: Personal workspaces stay personal in the organization's settings
  Each member gets a workspace of their own the first time they open LangWatch
  in an organization: a team and a project only they belong to. Under the hood
  it is a team, so permissions, budgets and retention work as on any team, but
  it is not a team an administrator manages. The server already refuses a role
  on it and refuses to archive it, so the screens an administrator manages from
  list shared teams only and count the personal workspaces apart.

  @unit
  Scenario: The team access list an administrator manages leaves personal workspaces out
    Given an organization with a shared team and a member's personal workspace
    When the team access list is read
    Then only the shared team is listed

  @unit
  Scenario: Teams are counted apart from personal workspaces
    Given an organization with two shared teams and three personal workspaces
    When its live teams are counted
    Then two shared teams and three personal workspaces are counted

  @unit
  Scenario: An administrator's teams with members hold their own personal workspace only
    Given an organization with a shared team and personal workspaces for two members
    When one of those members, an administrator, lists the teams with their members
    Then the shared team and their own workspace are listed
    And the other member's workspace is not

  @unit
  Scenario: Pickers that place a role or a project offer shared teams only
    Given an administrator's scope graph holding shared teams and members' personal workspaces
    When a team picker builds its options
    Then only the shared teams are offered

  @unit
  Scenario: The team list says how many personal workspaces it leaves out
    Given an organization with personal workspaces
    When the team list is shown to an administrator
    Then one line says how many personal workspaces there are and that each person manages their own
    And no line is shown when there are none

  @unit
  Scenario: The management API's team list keeps other members' personal workspaces out
    Given an organization with a shared team and personal workspaces for two members
    When one member's personal key lists the organization's teams
    Then the shared team and that member's own workspace are listed
    And a service key, which belongs to no member, lists only the shared team

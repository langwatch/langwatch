Feature: Gateway scope pickers offer shared teams and the reader's own workspace
  A member's personal workspace is a team under the hood, but it is theirs to
  configure. The pickers that scope a budget, a virtual key or a routing policy
  offer the organization's shared teams and the reader's own personal workspace,
  never another member's.

  @unit
  Scenario: A scope picker leaves other members' personal workspaces out
    Given an organization with a shared team and personal workspaces for two members
    When one of those members opens a gateway scope picker
    Then the shared team and their own workspace are offered
    And the other member's workspace is not

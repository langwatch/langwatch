@unit
Feature: Permission resolution
  As the platform
  I need one answer to "may this caller do this here"
  So that every surface gates on the same decision instead of its own copy

  The decisions below were pinned by the monolith's rbac suites before the
  authorization engine took them over. They are restated here against the
  seams that make them now: the manage-implication rule in the registry, the
  built-in role bags, the service's resolution over stored rows, and the
  tRPC check that carries the verdict into a request.

  # ==========================================================================
  # The manage-implication rule
  # ==========================================================================

  Scenario: A direct grant satisfies its own request
    Given a caller holding "workflows:view"
    When "workflows:view" is requested
    Then the request is satisfied

  Scenario: A manage grant satisfies the read and write actions on its resource
    Given a caller holding "workflows:manage"
    When view, create, update or delete is requested on workflows
    Then each request is satisfied

  Scenario: Deleting the organization is never implied by managing it
    Given a caller holding "organization:manage" but not "organization:delete"
    When "organization:delete" is requested
    Then the request is refused
    And a key holding "organization:manage" cannot mint a key with "organization:delete"
    But view on the organization is still satisfied by the manage grant

  Scenario: A view grant never satisfies manage
    Given a caller holding "workflows:view"
    When "workflows:manage" is requested
    Then the request is refused

  Scenario: A grant on one resource never reaches another
    Given a caller holding "datasets:manage"
    When any workflows permission is requested
    Then the request is refused

  Scenario: An empty permission bag satisfies nothing
    Given a caller holding no permissions
    When any permission is requested
    Then the request is refused

  Scenario: Sharing a trace is not implied by any manage grant
    Given traces carry read and share but no manage action
    When a caller holding "traces:share" requests "traces:view"
    Then the request is refused

  Scenario: A malformed permission request matches nothing
    Given a caller holding "workflows:manage"
    When a request names a bare resource, a bare action or an empty action
    Then the request is refused

  Scenario: Permission comparison is case sensitive
    Given a caller holding "workflows:manage"
    When "WORKFLOWS:VIEW" is requested
    Then the request is refused

  Scenario: A mixed custom bag resolves each resource on its own grant
    Given a custom role granting manage on workflows and view on datasets
    When permissions are requested across both resources
    Then each resource answers from its own grant, never the widest one

  # ==========================================================================
  # What the built-in roles carry
  # ==========================================================================

  Scenario: A team admin holds the whole project lifecycle
    Given a team admin
    When they view, create, update, delete or manage a project
    Then every action is allowed
    And they may administer the team

  Scenario: A team member creates and updates projects but never deletes one
    Given a team member
    When they create or update a project
    Then the action is allowed
    But deleting or administering the project is refused

  Scenario: A team viewer reads and changes nothing
    Given a team viewer
    When they read a project, its workflows and its datasets
    Then the reads are allowed
    But every create, update, delete and manage is refused

  Scenario: Cost visibility starts at team member
    Given the built-in team roles
    When cost is requested
    Then a member and an admin may see it and a viewer may not

  Scenario: Traces carry read and share, never manage
    Given the built-in team roles
    When "traces:manage" is requested
    Then no role grants it
    And only a member and above may share a trace

  # Alex, 2026-10-06 (Q97): the playground's completion route asks
  # playground:view, so the built-in administrators carry it.
  Scenario: The built-in administrators may open the playground
    Given the built-in team and organization roles
    When "playground:view" is requested
    Then a team admin and an organization admin are allowed
    But a team member, a team viewer and a plain organization member are refused

  Scenario: A CUSTOM team role falls back to the viewer bag
    Given a team binding on the CUSTOM role with no permissions of its own
    When a permission is requested
    Then it resolves against the viewer bag

  Scenario: An organization admin holds the organization and its governance surfaces
    Given an organization admin
    When they act on the organization or any governance surface
    Then the action is allowed
    And a manage grant satisfies a view-level check

  Scenario: A plain organization member holds no governance permission
    Given a plain organization member
    When any governance permission is requested
    Then the request is refused

  Scenario: A lite member reads the product, comments on it, and configures nothing
    Given a lite member
    When they read the product surfaces or annotate a trace
    Then the action is allowed
    But every configuration and gateway permission is refused

  Scenario: A lite member reads who is in the organization on any project
    Given a lite member
    When the Users page asks members:view on their active project
    Then the read is allowed
    But inviting, approving and changing roles stay refused

  # A Lite seat is bought for people who read dashboards, and most dashboards
  # chart cost, so a Lite member sees cost where a team viewer does not.
  Scenario: A lite member sees cost on the projects they reach
    Given a lite member
    When cost is requested
    Then the read is allowed
    But changing anything beyond annotations stays refused

  # ==========================================================================
  # Resolution over stored rows
  # ==========================================================================

  Scenario: An unresolvable scope id is denied like any other
    Given a project id that resolves to no project
    When a permission is checked on it
    Then the check is denied and carries no organization role

  Scenario: An archived project resolves to no scope, as an unknown one does
    Given a project that has been archived
    When its team and organization are resolved
    Then nothing is resolved for it, for every caller

  Scenario: A caller with no organization membership resolves nothing
    Given a caller with a binding but no membership in the owning organization
    When a permission is checked
    Then the check is denied for want of membership

  Scenario: A group binding authorizes exactly like a direct one
    Given a caller whose only binding reaches them through a group
    When a permission that binding carries is checked
    Then the check is allowed

  Scenario: A built-in role binding grants its bag
    Given a caller with an admin binding on the project's team
    When a permission that role carries is checked
    Then the check is allowed

  Scenario: A custom role binding is authoritative for its holder
    Given a caller bound to a custom role
    When a permission the role lists is checked
    Then the check is allowed
    And a permission it does not list is denied while the organization role is still reported

  Scenario Outline: Every decision carries the caller's organization role
    Given a caller who is a <orgRole> of the organization
    When a permission is checked on one of its projects
    Then the decision reports <orgRole>

    Examples:
      | orgRole  |
      | ADMIN    |
      | MEMBER   |
      | EXTERNAL |

  Scenario Outline: A team role decides the outcome at project scope
    Given a caller with a <teamRole> binding on the project's team
    When they attempt an action requiring "<permission>"
    Then the action is <outcome>

    Examples:
      | teamRole | permission      | outcome |
      | ADMIN    | analytics:view  | allowed |
      | ADMIN    | datasets:manage | allowed |
      | ADMIN    | team:manage     | allowed |
      | MEMBER   | analytics:view  | allowed |
      | MEMBER   | datasets:manage | allowed |
      | MEMBER   | team:manage     | denied  |
      | VIEWER   | analytics:view  | allowed |
      | VIEWER   | datasets:manage | denied  |
      | VIEWER   | team:manage     | denied  |

  Scenario: The demo project opens read-only for a signed-in caller
    Given a configured demo project
    When a signed-in caller with no membership opens it
    Then the read-only tour is allowed
    And anything the tour does not carry is refused
    And the same id is an ordinary project when no demo project is configured

  Scenario: Every organization member holds the member floor
    Given an organization member with no bindings and no teams
    When they read the organization or the personal tool catalogue
    Then the reads are allowed
    But managing the organization is refused

  Scenario: A lite member is never promoted by an organization-scoped binding
    Given a lite member carrying a stray organization-scoped admin binding
    When they read the organization
    Then the read is allowed
    But managing the organization is refused

  Scenario: A team administrator gains no organization permission
    Given a plain organization member who administers a team
    When they attempt to manage the organization
    Then the attempt is refused

  Scenario: An organization admin manages any team without joining it
    Given an organization admin with an organization-scoped binding and no team membership
    When they administer a team in that organization
    Then the action is allowed

  Scenario: A lite member is refused every mutating permission
    Given a lite member with a viewer binding
    When they attempt any mutating permission at project or team scope
    Then the attempt is refused as a lite-member restriction
    And the readable permissions of the lite bag stay allowed

  Scenario: A lite member's custom role overrides the cap in both directions
    Given a lite member bound to a non-empty custom role
    When a permission the role lists is checked
    Then the check is allowed
    And a permission it does not list is denied

  # ==========================================================================
  # Personal workspaces (ADR-272, specs/ai-gateway/governance/personal-project-privacy.feature)
  # ==========================================================================

  Scenario: An organization-wide role stops at a personal workspace
    Given a member who is no organization admin
    And they hold a custom role on the whole organization, directly or through a group
    And overseer access is off, which is the default
    When they ask to read a project or team in another person's personal workspace
    Then the request is refused as private, and nothing is read from the store
    But the same role reaches every shared project and team

  Scenario: With overseer access on, only an overseer is let in besides the owner, to look
    Given overseer access is on for the organization
    When people and keys with every kind of role and grant ask for any permission in a personal workspace
    Then its owner holds all that their grants give in a shared one
    And an organization admin holds the views as well as what they hold with it off, and nothing that changes the workspace
    And everybody else holds what they hold with overseer access off

  Scenario: Every grant an owner holds counts in their own personal workspace
    Given someone who owns a personal workspace
    And they hold a role on its team, or a custom role on the whole organization
    When they ask to read it, with overseer access on or off
    Then the request is allowed as far as that role goes

  Scenario: Every way of asking gives the same answer about a personal workspace
    Given people and keys with every kind of grant on one personal project
    When each asks by id, in a batch, for a proof, or with a scope built by hand
    Then each gets the same answer however it asks

  Scenario: An organization admin's grants reach a personal workspace
    Given someone with the Admin role, or holding "organization:manage" on the organization
    And they hold it directly or through a group
    When they ask to read another person's personal project with overseer access on
    Then the request is allowed, and a request to change it is refused
    But with overseer access off it is refused

  Scenario: A grant on a personal workspace itself keeps its reach
    Given a personal project, with one owner on record, with none, or with two different ones
    When someone holding a grant on that project or its team asks to read it, alone, in a batch or in bulk
    Then with overseer access on or off it is allowed only to the owner, or where the owner is not clear
    And there as far as that grant goes

  Scenario: An API key reaches a personal workspace only as far as its user does
    Given a personal project and keys granted a role on the whole organization
    When the owner's key asks to read it
    Then the request is allowed, with overseer access on or off
    When an admin's own key asks
    Then the request is allowed only with overseer access on
    When a key with no user, or the key of a member with an organization-wide role asks
    Then the request is refused, with overseer access on or off

  Scenario: An organization-wide role keeps budgets and keys in a personal workspace
    Given a member whose organization-wide role carries budgets, virtual keys and project settings
    And overseer access is off
    When they use those permissions on somebody else's personal project
    Then the ones for budgets and virtual keys are allowed
    And changing the project's settings, and reading the project itself, are refused

  Scenario: A permission only the organization confers is kept in a personal workspace
    Given a member, a Billing-role holder and someone whose custom role lists "sso:view"
    And none of them is an organization admin, and overseer access is off
    When they open their own personal project or ask about a colleague's
    Then each keeps every permission that only an organization-wide grant can confer
    But reading a colleague's traces, analytics or project is refused

  Scenario: A scope that leaves out whether it is personal is never taken as shared
    Given a scope that does not say whether it is in a personal workspace
    When someone asks for what is inside
    Then the workspace is looked up before the decision
    And it counts as a personal one with no owner when nothing answers
    And nothing is looked up for a permission that a grant keeps there or that belongs to the organization

  # ==========================================================================
  # Carrying the verdict into a request
  # ==========================================================================

  Scenario: An unauthenticated caller is refused before any scope id is read
    Given a request with no session
    When a declared permission check runs
    Then the request is refused without a decision being asked for

  Scenario: A permitted decision carries the organization role onto the request
    Given a decision naming the caller's organization role
    When the declared check passes
    Then the role is on the request context for the resolver behind it
    And a decision naming no role leaves the context's role unset

  Scenario: A denied request is never marked as checked
    Given a decision refusing the caller
    When the declared check runs
    Then the request is refused and never marked as checked

  Scenario: A declared check and an imperative check decide through the same service
    Given an organization admin
    When one permission is decided for them by a declared check and by an imperative check
    Then both are permitted by the one authorization service
    And the declared decision names the caller's organization role

  @integration
  Scenario: A permission check reads only the caller's own grants
    Given an organization holding many thousands of live grants
    When a check collects the bindings of one user or one API key
    Then it finds that caller's grants without reading the organization's other grants

  Scenario: A team scope names whether it is a personal workspace
    Given a personal team
    When its scope is resolved
    Then the scope carries that it is personal and the workspace name

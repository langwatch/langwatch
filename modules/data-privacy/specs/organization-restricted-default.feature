Feature: Captured content restricted by default for the whole organization
  As an organization admin of a company that handles personal data
  I want trace input and output restricted for the whole organization by default
  So that only the teams or projects I grant back can read them, from the settings page or the API

  # The organization rule is the default every project inherits. A team or
  # project rule that restricts the same category to a wider audience grants it
  # back for that team or project only; the nearest rule that sets a category
  # wins. The organization rule needs no project: it can be written before the
  # first project exists and applies to every project created after it.

  Background:
    Given an organization "acme" with a team "support" holding project "helpdesk" and a team "platform" holding project "web-app"

  Rule: The organization default and narrower grants resolve per project

    @unit
    Scenario: An organization rule restricts input and output in every project
      Given an organization rule that restricts trace input and output to admins
      When the privacy policy is resolved for "helpdesk" and for "web-app"
      Then trace input and output are visible only to admins in both projects

    @unit
    Scenario: A team rule grants restricted content back to its members
      Given an organization rule that restricts trace input and output to admins
      And a team rule on "support" that restricts trace input and output to all members
      When the privacy policy is resolved for "helpdesk" and for "web-app"
      Then trace input and output are visible to all members of "helpdesk"
      And trace input and output stay visible only to admins in "web-app"
      And a plain member reads the input of "helpdesk" but not of "web-app"

    @unit
    Scenario: A project rule narrows its team's grant again
      Given an organization rule that restricts trace input to admins
      And a team rule on "support" that restricts trace input to all members
      And a project rule on "helpdesk" that restricts trace input to the "security" group
      When the privacy policy is resolved for "helpdesk"
      Then trace input is visible only to the "security" group in "helpdesk"

    @unit
    Scenario: A team rule that sets another control leaves the organization restriction in place
      Given an organization rule that restricts trace input to admins
      And a team rule on "support" that only sets strict PII redaction
      When the privacy policy is resolved for "helpdesk"
      Then trace input stays visible only to admins in "helpdesk"

  Rule: The settings page works at the organization with or without a project

    @unit
    Scenario: An organization admin opens the settings for an organization with no project yet
      Given the organization "acme" has no project
      And "alice" manages the organization
      When "alice" reads the organization's privacy settings
      Then the organization is offered as a scope to write a rule at
      And the effective policy shown is the organization baseline

    @unit
    Scenario: An organization admin writes the organization rule before any project exists
      Given the organization "acme" has no project
      And "alice" manages the organization
      When "alice" saves an organization rule that restricts trace input to admins
      Then the rule is stored at the organization scope
      And a project created later in "acme" resolves trace input as visible only to admins

    @unit
    Scenario: An organization-anchored write aimed at another organization's scope is refused
      Given a team "rival-team" in another organization
      When "alice" saves a rule on "rival-team" from the settings of "acme"
      Then the save is refused as a scope outside the organization
      And no rule is stored

    @unit
    Scenario: An organization-anchored write aimed at a scope that does not exist is refused
      When "alice" saves a rule on a team that does not exist from the settings of "acme"
      Then the save is refused as a missing scope

    @unit
    Scenario: The organization-anchored procedures declare the permission of the tier they write
      Then reading the organization's privacy settings asks organization:view
      And writing or removing an organization or department rule asks organization:manage at the organization
      And writing or removing a team rule asks team:manage at that team
      And writing or removing a project rule asks project:manage at that project

    @unit
    Scenario: The organization settings carry the baseline of each team the reader may write in
      Given an organization rule that restricts trace input to admins
      And a team rule on "support" that captures trace input
      And "alice" manages the organization
      When "alice" reads the organization's privacy settings
      Then the baseline for "support" captures trace input
      And the baseline for "platform" restricts trace input to admins

    @unit
    Scenario: The organization settings carry what a rule at each project inherits
      Given an organization rule that restricts trace input to admins
      And a department rule on "risk" that captures trace input, where project "web-app" sits
      And a personal-projects rule at the organization that drops trace input
      And a personal project "scratch" in team "platform"
      When "alice" reads the organization's privacy settings
      Then the baseline a rule at "web-app" inherits captures trace input
      And the baseline a rule at "scratch" inherits drops trace input
      And the baseline for team "platform" still restricts trace input to admins

    @integration
    Scenario: A project rule picked on the organization page inherits through the project's department
      Given the organization page is open
      And the baseline for team "platform" restricts trace input
      And the baseline a rule at project "web-app" inherits captures trace input through its department
      When a new rule is started for project "web-app"
      Then its input control inherits Captured

    @integration
    Scenario: A project rule picked on the organization page shows what that project inherits
      Given the organization page is open
      And the baseline for team "support" captures trace input while the organization restricts it
      When a new rule is started for project "helpdesk"
      Then its input control inherits Captured

    @integration
    Scenario: The effective summary on the organization page follows the selected scope
      Given the organization page is open
      When the scope filter selects team "support"
      Then the effective summary shows the baseline of "support" under its name
      When the scope filter selects the organization
      Then the effective summary shows the organization baseline

    @integration
    Scenario: A failed read of the organization settings offers Retry
      Given the organization's privacy settings cannot be read
      When the Data Privacy page opens with no project in scope
      Then it says the settings could not be loaded
      And Retry reads them again

    @integration
    Scenario: An organization rule saved on the page marks every project's settings stale
      Given the organization page is open
      When an organization rule is saved
      Then the organization settings and every cached project's settings are read again

    @integration
    Scenario: A rule saved or removed from a project page marks the organization settings stale
      Given the Data Privacy page is open at project "helpdesk"
      When a rule is saved or removed there
      Then the organization settings and every cached project's settings are read again

    @integration
    Scenario: The settings page opened with no project in scope reads the organization settings
      Given the reader is in organization "acme" with no project in scope
      When the Data Privacy page opens
      Then it lists the organization's rules
      And "Add privacy rule" offers the organization as a scope

  Rule: The REST API writes and reads the same rules as the page

    The `/api/data-privacy` family is reached with an organization key. Each
    write declares the permission of the tier it writes, so a key that holds
    `organization:manage` writes every tier, and a key that holds only
    `team:manage` on one team writes only that team's rule.

    # The route picks organization:manage from the body's scope; the real organization door asks it.
    @unit
    Scenario: The organization key door answers a permission chosen at its own organization
      Given an organization key whose grant holds organization:manage
      When a route that chose its permission from the input asks it at the key's organization
      Then the door asks the key's grants at that organization and permits
      And asked at another organization, it refuses without asking the grants

    @integration
    Scenario: An organization key sets the organization default and a team grant-back
      Given an organization key holding organization:manage
      When it puts an organization rule that restricts trace input and output to admins
      And it puts a team rule on "support" that restricts trace input and output to all members
      Then listing the rules returns both
      And the effective policy of "helpdesk" shows input visible to all members
      And the effective policy of "web-app" shows input visible only to admins

    @integration
    Scenario: An organization rule is put through the API before the organization has a project
      Given an organization key holding organization:manage
      And the organization "acme" has no project
      When it puts an organization rule that restricts trace input to admins
      Then the rule is stored at the organization scope

    @integration
    Scenario: A key without organization:manage cannot put the organization rule
      Given an organization key that does not hold organization:manage
      When it puts an organization rule
      Then the request is refused as forbidden
      And no rule is stored

    # The organization key door reads the team before the route runs and hides another
    # organization's team as missing, so both cases answer the same.
    @integration
    Scenario: A rule aimed at another organization's team is refused through the API
      Given an organization key holding organization:manage
      When it puts a rule on a team of another organization
      Then the request is refused as team not found
      And no rule is stored

    @integration
    Scenario: A rule aimed at a team that does not exist is refused through the API
      Given an organization key holding organization:manage
      When it puts a rule on a team that does not exist
      Then the request is refused as team not found

    @integration
    Scenario: A personal-only rule at a team or project is refused through the API
      Given an organization key holding organization:manage
      When it puts a rule on "support" marked personal-only
      Then the request is refused as a validation error
      And no rule is stored

    # An API key is bounded by its own grants, so it may keep the keys a rule names but add none.
    @integration
    Scenario: An organization key cannot add an API key to an audience through the API
      Given an organization key holding organization:manage
      And the organization has a live organization key "analysis-agent"
      When it puts an organization rule whose restricted audience names "analysis-agent"
      Then the request is refused as adding an API key
      And no rule is stored

    @integration
    Scenario: An organization key keeps an API key the rule already names through the API
      Given an organization admin stored an organization rule whose audience names "analysis-agent"
      When an organization key puts the rule again, still naming "analysis-agent"
      Then the rule is stored and still names "analysis-agent"

    @unit
    Scenario: A save that keeps a key cannot restore one an admin removed meanwhile
      Given a rule on "helpdesk" whose audience names the key "analysis-agent"
      And an organization key saves the rule again, keeping "analysis-agent"
      When an organization admin removes "analysis-agent" from the rule before that save is stored
      Then the key's save is refused as adding an API key
      And the rule no longer names "analysis-agent"
      And an organization admin's save in the same race checks "analysis-agent" again against the organization's keys

    @unit
    Scenario: A personal-only rule target is accepted only at the organization and department
      Then a personal-only target at the organization or a department is accepted
      And a personal-only target at a team or a project is refused, on the page and the API
      And a target that carries a field it does not name is refused

    @integration
    Scenario: An invalid rule is refused through the API
      Given an organization key holding organization:manage
      When it puts an organization rule whose disposition is not one of capture, restrict or drop
      Then the request is refused as a validation error

    @integration
    Scenario: An organization key removes the team grant-back
      Given an organization key holding organization:manage
      And a team rule on "support" that restricts trace input to all members
      When it deletes the team rule on "support"
      Then the effective policy of "helpdesk" falls back to the organization rule

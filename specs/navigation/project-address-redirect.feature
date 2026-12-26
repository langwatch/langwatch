Feature: Addresses that name the wrong project
  As a member following a link from a mail, a doc or an old bookmark
  I want an address written without my project to open the same page in my project
  And a link to a project I cannot open to say so
  So that a link lands where it can, and I am never silently sent somewhere else

  Main redirected these from `useOrganizationTeamProject`, which every page
  mounted. The branch moved the resolution into organization's scope and left
  the redirect behind, so `/@project/traces` drew my traces under an address
  naming no project, and `/{slug}/not-found` threw for want of the navigation
  host. Alex ruled the redirect lives in the navigation shell.

  A project I cannot open used to be swapped for mine without a word. It is now refused with
  the waiting dialog of modules/organization/specs/team-access-waiting.feature, which names the
  project, whom to ask and offers Request access. While overseer access is off, the
  address of a personal project names nobody and offers no request (ADR-272).

  @unit
  Scenario: An address that names nothing draws the 404 inside the chrome
    Given the route table the shell builds its router from
    When the 404 and the @project forward are located in it
    Then both sit under the chrome layout, which mounts the navigation host

  @unit
  Scenario: An address naming a project I cannot open is refused, not swapped for mine
    Given my workspace resolved to the project "mine"
    When I open "/billing-bot/traces/abc"
    Then I am not sent anywhere
    And the shell refuses the project "billing-bot", also when I have no project at all

  @unit
  Scenario: An @project address opens the same page in my project
    Given my workspace resolved to the project "mine"
    When I open "/@project/traces/abc?view=table"
    Then I am sent to "/mine/traces/abc?view=table"

  @unit
  Scenario: A page name in the project's place opens that page in my project
    Given my workspace resolved to the project "mine"
    When I open "/analytics"
    Then I am sent to "/mine/analytics"

  @unit
  Scenario: An address naming my project stays where it is
    Given my workspace resolved to the project "mine"
    When I open "/mine/traces"
    Then I am not sent anywhere

  @unit
  Scenario: Nothing is redirected while the workspace is still resolving
    Given my session or my organization graph has not settled
    When I open "/billing-bot/traces"
    Then I am not sent anywhere and nothing is refused until it has

  @unit
  Scenario: The demo project address stays where it is
    Given the deployment shares a demo project "demo"
    When I open "/demo/traces"
    Then I am not sent anywhere

  @integration
  Scenario: The shell sends a wrong project address to the reader's project
    Given the navigation shell draws "/@project/traces?view=table"
    And my workspace resolved to the project "demo"
    When the chrome renders
    Then the address is replaced once with "/demo/traces?view=table"

  @integration
  Scenario: The shell refuses a project the reader cannot open
    Given the navigation shell draws "/billing-bot/traces"
    And my workspace resolved to the project "demo"
    When the chrome renders
    Then the address is not replaced
    And the team access dialog names the project "billing-bot" instead of the page

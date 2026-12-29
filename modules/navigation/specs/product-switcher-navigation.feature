Feature: Product switcher navigation
  As a user on the product-switcher navigation mode
  I want the top bar to carry the product, organization and scope
  So that the sidebar holds only the pages of the product I am in

  The product-switcher shell renders when the device mode is
  "product-switcher" and the navigation flag is on. The top bar reads,
  left to right: the logo, the product dropdown, the organization, and
  the product-native scope. The dropdown advertises each product with
  its pitch line so a first-time visitor learns what each one does.
  Settings and internal ops pages keep the current chrome until their
  own shells land.

  On small screens the sidebar keeps the responsive collapse the
  current chrome has; the hover-expanded rail behaves the same way.

  @integration
  Scenario: The product switcher lists the reachable products with their pitch lines
    Given I am on the product-switcher mode
    And I can reach LLM Ops and the Gateway
    When I open the product switcher
    Then I see "LLM Ops" with "Observe, evaluate and test your agents"
    And I see "Gateway" with "Route, meter and bill LLM usage"
    And the product I am in carries the active mark

  # Owner, 2026-12-23: coding agents and LLM apps are apart in the menu. Dashboards leads with no
  # title, as it gathers from all of them. It ships with Dashboards, so with release_dashboards
  # off for the organization the menu stays as it was.
  @integration
  Scenario: The product switcher keeps my coding agents apart from my team's apps
    Given Dashboards is on for "ACME"
    And I can reach Coding agents, LLM Ops, the Gateway and Governance there
    When I open the product switcher
    Then "Coding agents" is under "Your work"
    And "LLM Ops" is under "Your team"
    And "Gateway" and "Governance" are under "All of ACME"

  @integration
  Scenario: The product switcher is one plain list while Dashboards is off
    Given Dashboards is off for "ACME", or not known yet
    And I can reach Coding agents, LLM Ops, the Gateway and Governance there
    When I open the product switcher
    Then it lists the four in that order, with no "Your work", "Your team" or "All of ACME"

  @integration
  Scenario: The product switcher shows no title over an empty group
    Given Dashboards is on and Coding agents is off for my organization
    When I open the product switcher
    Then "Your work" is not in the list

  @unit
  Scenario: Dashboards leads the product switcher
    Given I can reach Dashboards, Me and LLM Ops
    When I open the product switcher
    Then "Dashboards" is the first product in the list

  @integration
  Scenario: A product I cannot reach is not offered
    Given I am on the product-switcher mode
    And Governance is not reachable for me
    When I open the product switcher
    Then Governance is not in the list

  @integration
  Scenario: Switching product opens that product's home
    Given I am on an LLM Ops page in the product-switcher mode
    When I pick "Gateway" in the product switcher
    Then I am sent to the Gateway home

  @integration
  Scenario: The product selector reads as a raised pill
    Given I am on the product-switcher mode
    When the top bar renders
    Then the product selector has its own surface, a border and a radius

  @integration
  Scenario: The organization and the scope start at the content column
    Given I am on the product-switcher mode
    When the top bar renders
    Then the logo and the product selector take the width of the sidebar column
    And the organization and the scope start where the content column starts
    And they stay there when the product name is longer or shorter

  @integration
  Scenario: A single organization shows as plain text
    Given I belong to one organization
    When the product-switcher top bar renders
    Then the organization name is plain text with no menu
    And an organization mark sits before the name, which carries a name's weight

  @integration
  Scenario: A multi-organization user switches organization in place
    Given I belong to two organizations
    When I pick the other organization in the top bar
    Then the device stores that organization as selected
    And the stored project selection is cleared
    And I am sent to the same product in that organization when it is reachable there

  @integration
  Scenario: The organization menu ends with a New organization entry
    Given I belong to two organizations
    When I open the organization menu in the top bar
    Then the last entry is "New organization" with a plus mark before it

  @integration
  Scenario: New organization asks first whether a team would do
    Given I belong to two organizations
    When I pick "New organization" in the organization menu
    Then a dialog says a new organization is a completely separate LangWatch account
    And it offers "Proceed with New Organization" as the primary action
    And it offers "Create New Team" beside it

  @integration
  Scenario: Create New Team opens the create-team drawer of the current organization
    Given the New organization dialog is open
    And I may manage the current organization
    When I pick "Create New Team"
    Then the dialog closes
    And the organization's create-team drawer opens

  @integration
  Scenario: Create New Team is unavailable to someone who cannot manage the organization
    Given the New organization dialog is open
    And I may not manage the current organization
    Then "Create New Team" is disabled with the reason that only organization admins create teams

  @integration
  Scenario: Proceed with New Organization opens organization creation
    Given the New organization dialog is open
    When I pick "Proceed with New Organization"
    Then I am sent to the welcome screen asking for a new organization

  @integration
  Scenario: The LLM Ops scope shows the project switch chip
    Given I am on an LLM Ops page in the product-switcher mode
    Then the top bar shows the current project as a chip
    And the chip opens a menu with the organization's projects

  # Owner, 2026-12-23: a personal project holds its owner's coding agents, so it is found under
  # Coding agents and not among the team's projects. It ships with Dashboards, so with
  # release_dashboards off for the organization the picker stays as it was.
  @integration
  Scenario: My personal project is not in the LLM Ops project picker
    Given Dashboards is on for my organization
    And I have a personal project and can reach Coding agents
    When I open the project picker in LLM Ops
    Then it lists my teams' projects and no personal project, mine or a colleague's

  @integration
  Scenario: My personal project stays in the project picker while Dashboards is off
    Given Dashboards is off for my organization, or not known yet
    And I have a personal project
    When I open the project picker on the Prompts, Workflows, Experiments or Simulations page
    Then it lists my own personal project beside my teams' projects, whether Coding agents is on or off
    And picking it opens that same page in my personal project
    And it lists no colleague's personal project

  # Coding agents links my personal project's Traces, the library pages I turned on and, under
  # "Build and test", its Prompts, Connected agents, Workflows, Evaluators, Experiments and
  # Simulations.
  @integration
  Scenario: With my personal project out of the picker, Coding agents leads to it
    Given Dashboards is on for my organization
    And I have a personal project and can reach Coding agents
    When I open Coding agents
    Then its Traces entry opens my personal project's traces
    When I type "prompts", "workflows", "experiments" or "simulations" in Quick Search on that page
    Then the page I pick opens in my personal project

  @integration
  Scenario: Coding agents lists my personal project's pages under Build and test
    Given Dashboards is on for my organization
    And I have a personal project with a workflow of its own, and may view all its pages
    When I open Coding agents
    Then after Configure "Build and test" lists, in this order, Prompts, Connected agents, Workflows, Evaluators, Experiments and Simulations
    And each page opens in my personal project
    And Simulations expands to Scenarios and Runs, which open in my personal project

  @integration
  Scenario: The icon column keeps Build and test as named icons
    Given Dashboards is on for my organization
    And the sidebar shows only its icons
    When I open Coding agents
    Then each page of "Build and test" shows its icon, named for the page

  # An unseen button stood where each group's heading was, and the Tab key stopped on it.
  @integration
  Scenario: The icon column shows a thin line where a group's heading was
    Given Dashboards is on for my organization
    And the sidebar shows only its icons
    When I open Coding agents or LLM Ops
    Then a thin line stands where each open group's heading was, and the Tab key passes it by
    And a group I folded shows an arrow the Tab key reaches
    But with Dashboards off the icon column is as it was

  @integration
  Scenario: Build and test lists Workflows only once my personal project has one
    Given Dashboards is on for my organization
    And my personal project has no workflow of its own
    When I open Coding agents
    Then "Build and test" lists its other pages and no Workflows

  @integration
  Scenario: Agent Testing takes the place of Simulations under Build and test
    Given Dashboards and Agent Testing are on for my organization
    When I open Coding agents
    Then "Build and test" lists Agent Testing and no Simulations
    And it lists neither while Agent Testing is not known yet

  @integration
  Scenario: Build and test lists only the pages I may view in my personal project
    Given Dashboards is on for my organization
    When I open Coding agents and may not view prompts in my personal project
    Then "Build and test" lists no Prompts
    When I open Coding agents and may not view evaluations in my personal project
    Then "Build and test" lists no Connected agents and no Evaluators
    And there is no "Build and test" when I may view none of its pages

  # Coding agents always has my personal project in view, so a second read could only fail apart.
  @integration
  Scenario: Build and test goes by the rights the page already holds
    Given Dashboards is on for my organization
    When I open Coding agents
    Then "Build and test" lists the pages those rights allow
    And what I may do in my personal project is not asked a second time

  @integration
  Scenario: Build and test marks the page I am on
    Given Dashboards is on for my organization
    When I open the Prompts, Connected agents or Evaluators page of my personal project
    Then only that page is marked as the current page
    And on its Scenarios page Simulations is open with Scenarios marked

  @integration
  Scenario: Coding agents has no Build and test while Dashboards is off
    Given Dashboards is off for my organization, not known yet, or could not be read
    And I have a personal project
    When I open Coding agents
    Then it lists only My Usage, Traces, Sessions, Pull Requests and Configure
    And nothing is read for "Build and test"

  # Without this, someone whose organization has Coding agents off would lose the way to theirs.
  @integration
  Scenario: My personal project stays in the project picker when Coding agents is off
    Given Dashboards is on and Coding agents is off for my organization
    And I have a personal project
    When I open the project picker in LLM Ops
    Then it lists my own personal project beside my teams' projects
    And it lists no colleague's personal project

  @integration
  Scenario: My personal project's address keeps opening, as Coding agents
    Given I have a personal project
    When I open its traces page by its address
    Then the page opens and the product switcher reads "Coding agents"
    And so it does with Coding agents off for my organization

  @integration
  Scenario: The Me scope shows my name with a Personal badge
    Given I am on a Me page in the product-switcher mode
    Then the top bar shows my name with a "Personal" badge

  @integration
  Scenario: LLM Ops opens from the personal workspace
    Given I am on a Me page in the product-switcher mode
    When I open the product switcher
    Then LLM Ops is offered rather than greyed out
    And picking it opens the project I last worked in
    # The Me pages run in the personal workspace, and LLM Ops opens a
    # project of the organization. Reading the personal project as "no
    # project" left the way back into LLM Ops closed.

  @integration
  Scenario: LLM Ops opens a project I can reach when I have opened none yet
    Given I am on a Me page in the product-switcher mode
    And I have opened no project on this device
    When I pick "LLM Ops" in the product switcher
    Then I am sent to a project of a team I am allowed to open

  @integration
  Scenario: LLM Ops stays closed when the organization holds no project for me
    Given I am on a Me page in the product-switcher mode
    And no team I am allowed to open holds a project
    When I open the product switcher
    Then LLM Ops is greyed out

  @integration
  Scenario: Gateway and Governance carry no scope control
    Given I am on a Gateway page in the product-switcher mode
    Then the top bar shows no project chip and no personal badge

  @unit
  Scenario: A sticky personal workspace does not follow me onto an org-wide page
    Given the workspace I last worked in was my own personal one
    When I open a Gateway or a Governance page
    Then the page keeps the organization scope its address asks for
    And it does not render as my personal surface
    # The scope carried between pages is the workspace I was last in, not
    # something the address said. Gateway and Governance are organization-wide
    # by definition, so letting that sticky workspace decide put a Personal
    # badge, the personal sidebar and a lit-up Me in the switcher on a page
    # that is about the whole organization. Settings was already exempt for
    # the same reason.

  @integration
  Scenario: The sidebar ignores the page's auto-hide request in the new modes
    Given a page that collapses the sidebar in the current chrome
    When it renders in the product-switcher mode
    Then the sidebar stays expanded

  @unit
  Scenario: A project whose slug reads like a product keeps the project shell
    Given a project whose slug starts with the name of a top-level product
    When I open one of its pages
    Then the page renders as a project page in the LLM Ops product
    And it does not render as the personal or the settings surface

  @integration
  Scenario: The project menu opens with a focused search field
    When I open the project menu
    Then a search field sits at the top of the menu and holds the focus
    And this holds however many projects the organization has

  @integration
  Scenario: Typing filters the projects by name across every team
    Given the project menu is open
    When I type part of a project's name or its team's name
    Then the menu lists only the matching projects, in their team groups
    And a team group with no matching project is hidden
    And "New Project" is hidden while I have text in the field

  @integration
  Scenario: No project matches what I typed
    Given the project menu is open
    When I type text that matches no project
    Then the menu shows one line: No projects match the text I typed

  @integration
  Scenario: The project search answers the keyboard
    Given the project menu is open
    When I move down the list with the arrow keys and press Enter
    Then the highlighted project opens

  @integration
  Scenario: Typing highlights the top result
    Given the project menu is open
    When I type enough of a project's name to narrow the list
    Then the first result is already highlighted, with no arrow key pressed
    When I press Enter
    Then that project opens

  @integration
  Scenario: Escape clears the search before it closes the menu
    Given the project menu is open
    And I have typed text in the search field
    When I press Escape
    Then the field is empty and the menu is still open
    When I press Escape again
    Then the menu closes

  @integration
  Scenario: Creating a project stays available while the list is unfiltered
    Given I may create projects in a team
    When I open the project menu without typing
    Then each team I can create a project in offers "New Project"

  @integration
  Scenario: A later navigation keeps the chrome while the workspace re-settles
    Given the chrome has drawn once
    When I navigate somewhere that makes my session or permissions read again
    Then the sidebar and top bar stay on screen
    And the page area is blank until the read settles, never the full loading splash

  # Product accents: the design system holds one map from product to accent
  # (packages/design-system/src/system/product-colours.ts). Navigation only
  # declares which product the address in view belongs to; the shell mounts that
  # declaration around the page, the open drawer and the footer together.

  @unit
  Scenario: Every registered product has an accent assignment and no other does
    Given the product registry and the design system's product colour map
    Then both name the same products

  @integration
  Scenario: The address in view names the product whose accent every surface reads
    Given the host services read an address under Me, LLM Ops, Gateway or Governance
    When a surface reads its product accent
    Then it reads that product's accent

  @integration
  Scenario: Settings, ops and an unreadable address reset to the unscoped accent
    Given the host services read a settings address, an ops address, the root, or no address
    When a surface reads its product accent
    Then it reads the unscoped accent and not the last product visited

  @integration
  Scenario: A page, the open drawer and a portalled menu read the same accent
    Given I am on a Me page with a routed drawer open
    When the page, the drawer and a menu portalled outside the page read their accent
    Then all three read the Me accent

  @integration
  Scenario: Changing product keeps the page's draft input
    Given I have typed into an input on a Me page
    When I move to a Gateway page that keeps the input mounted
    Then the accent changes to Gateway
    And the input is the same element with the text I typed

  @integration
  Scenario: The composition's presentation provider wraps the page, the drawer and the footer
    Given a composition that installs a presentation provider
    When a page, an open drawer and the footer render
    Then each of them reads what the provider supplies

  @integration
  Scenario: A composition with no presentation provider draws the page as before
    Given a composition that installs no presentation provider
    When a page renders
    Then the page renders unchanged

  @integration
  Scenario: The installed shell gives the page and the open drawer the product of the address
    Given the application shell with navigation's presentation provider
    When a page and a routed drawer open on a Me address and on a settings address
    Then both read the Me accent on the Me address
    And both read the unscoped accent on the settings address

  @integration
  Scenario: The switcher, rail and sidebar stay neutral inside any product scope
    Given the icon-rail shell inside a Me scope
    Then the active tile keeps its neutral selected surface
    And no navigation element is painted from a product colour

  @integration
  Scenario: A primary action draws the product's accent and nothing else changes
    Given a footer with a primary, a secondary, a destructive action and Cancel
    When it renders inside each product scope or none
    Then only the primary action takes the product's accent
    And Cancel, the secondary action and the destructive action keep their treatment

  @integration
  Scenario: A destructive primary stays red in every product
    Given a footer whose primary action is destructive
    When it renders inside a Me scope
    Then the primary action is red

  @integration
  Scenario: A page header's buttons stay outlined in every product
    Given a page header with a primary button and a plain button
    When it renders inside each product scope or none
    Then both buttons are outlined and neither takes the product's accent

Feature: Quick Search reaches every product
  As a user of the product switcher
  I want Quick Search to open any page of any product I can reach
  So that I can type a page name or switch product without leaving the keyboard

  Quick Search lists "Switch to <product>" for each reachable product, and
  every Coding agents, Gateway and Governance page, read from the lists the sidebars
  render. Each page carries its product's name beside it. A product the
  person cannot reach is left out, exactly as the product switcher leaves
  it out. Choosing a page navigates to it, and the product follows the address.

  @integration
  Scenario: Quick Search finds a page in another product by name
    Given I can reach Coding agents and Governance
    When I type "sessions" in Quick Search
    Then I see "Sessions" with "Coding agents"

  @integration
  Scenario: Quick Search finds a page in another product by keyword
    Given I can reach Coding agents, Gateway and Governance
    When I type "pull request" in Quick Search
    Then I see "Pull Requests" with "Coding agents"
    When I type "coding agent traces" in Quick Search
    Then I see "Traces" with "Coding agents"
    When I type "my usage" in Quick Search
    Then I see "My Usage" with "Coding agents"

  @integration
  Scenario: Choosing a page in another product switches product and navigates
    Given I am on an LLM Ops page
    When I choose "Virtual keys" with "Gateway" in Quick Search
    Then I am sent to the Gateway virtual keys page
    And the product I am in is Gateway

  @integration
  Scenario: Quick Search switches product
    Given I can reach Governance
    When I type "switch" in Quick Search
    Then I see "Switch to Governance"
    When I choose "Switch to Governance"
    Then I am sent to the Governance home

  @integration
  Scenario: A product I cannot reach is not offered in Quick Search
    Given Governance and Gateway are not reachable for me
    When I type "switch" in Quick Search
    Then I do not see "Switch to Governance"
    And I do not see "Switch to Gateway"
    And I see no Governance or Gateway page in Quick Search

  @integration
  Scenario: Quick Search offers the Me library pages that are turned on
    Given I turned on Datasets in my personal workspace
    When I type "datasets" in Quick Search
    Then I see "Datasets" with "Coding agents"
    And a library page I have not turned on is not offered

  @integration
  Scenario: Quick Search names LLM Ops beside its pages
    Given my project has recent coding agent sessions
    When I type "sessions" in Quick Search
    Then I see "Sessions" with "LLM Ops"
    And project pages such as "Analytics" carry "LLM Ops"

  @integration
  Scenario: Quick Search replaces Analytics with Dashboards when Dashboards is released
    Given Dashboards is reachable for me
    When I type "analytics" in Quick Search
    Then I see "Dashboards" and no entry named "Analytics"
    And "Dashboards" opens where the sidebar entry opens

  # A personal project's Dashboards opens the organization's full page, which is not in LLM Ops.
  @integration
  Scenario: Quick Search names Dashboards beside its entry from my personal project
    Given Dashboards is on for my organization
    When I type "dashboards" in Quick Search in my personal project
    Then I see the entry "Dashboards" with "Dashboards"
    But in a team's project, or with the organization's Dashboards library off, it is with "LLM Ops"

  @integration
  Scenario: Quick Search keeps Analytics while Dashboards is not reachable
    Given Dashboards is not reachable for me
    When I type "analytics" in Quick Search
    Then I see "Analytics" and no entry named "Dashboards"

  # Owner, 2026-11-24: "Create a dashboard ... like the + we have for each section, and then
  # opening up the dialog already on the new dashboard".
  @integration
  Scenario: Quick Search creates a dashboard where the Dashboards entry leads
    Given Dashboards is reachable for me and the organization's Dashboards library is on
    When I type "new dashboard", "create", "analytics" or "chart" in Quick Search
    Then I see the action "Create a dashboard"
    And choosing it opens "/dashboards?new=1", the library with its create dialog open

  # The project's Dashboards page has no create dialog: it makes a blank board at once.
  @integration
  Scenario: No Create a dashboard in Quick Search without the library
    Given the organization's Dashboards library is off, or Dashboards is not reachable for me
    When I type "new dashboard" in Quick Search
    Then there is no "Create a dashboard"

  # Seen in the running app, 2026-12-24: "money" offered only "Search in traces" and "Search in
  # docs", though a dashboard of that name existed.
  @integration
  Scenario: Quick Search finds a dashboard by name
    Given Dashboards is reachable for me
    And I can open the dashboard "Where the money goes" of the project "Shop"
    When I type "money" in Quick Search
    Then I see "Where the money goes" with "Dashboard in Shop"
    And choosing it opens "/shop/dashboards/<id>"

  @integration
  Scenario: Quick Search opens a dashboard in the organization's library
    Given Dashboards is reachable for me and the organization's Dashboards library is on
    When I choose the dashboard "Where the money goes" in Quick Search
    Then it opens at "/dashboards/<id>", as the library opens it

  @integration
  Scenario: Quick Search lists a dashboard only once it knows where it opens
    Given Dashboards is reachable for me
    And whether the organization's Dashboards library is on is still being read
    When I type "money" in Quick Search
    Then no dashboard is listed, the other results are, and it says it is searching
    And once the library is known to be on, the dashboard is listed and opens at "/dashboards/<id>"

  @integration
  Scenario: Quick Search tells two dashboards of one name apart
    Given I can open several dashboards named "Where the money goes"
    When I type "money" in Quick Search
    Then each row names the project it belongs to, if any, where I may read that project
    And one only I see adds "(Only me)", and one shared with the organization "(Organization)"

  # The project that only stores it is named on no screen (dashboard ADR-004).
  @integration
  Scenario: Quick Search names no project for a dashboard with no product
    Given an Only me and an Organization dashboard "Where the money goes", made at the top of Dashboards
    When I type "money" in Quick Search
    Then I see them with "Dashboard (Only me)" and "Dashboard (Organization)", and no project

  @integration
  Scenario: Quick Search names the author where project and scope are the same too
    Given Olive and Sam each made a dashboard "Where the money goes" in "Demo", with the same scope
    When I type "money" in Quick Search
    Then those two rows add ", by Olive" and ", by Sam"
    And a row that already reads apart names no author

  @integration
  Scenario: Quick Search offers no dashboard I cannot reach
    Given "release_dashboards" is off for me, or I lack "analytics:view", or the project in view is closed to me or an aggregate
    When I type a dashboard's name in Quick Search
    Then no dashboard is listed
    And the server is not asked for any

  @integration
  Scenario: Quick Search waits to know my access before it reads dashboards
    Given my organization, project or release flags are still being read
    When I type a dashboard's name in Quick Search
    Then no dashboard is listed
    And the server is not asked for any

  @integration
  Scenario: Typing in Quick Search asks the server for no new dashboard list
    Given Quick Search is open and Dashboards is reachable for me
    When I type "money" one letter at a time
    Then the organization's dashboards are read as one list, never by what I typed

  @integration
  Scenario: Quick Search lists the closest dashboard names first, ten at most
    Given I can open more than ten dashboards whose name holds "money"
    When I type "money" in Quick Search
    Then a dashboard named "Money" comes first, then names starting with it, then the rest
    And at most ten dashboards are listed
    And a listed one that reads the same as one left out still names its author

  @integration
  Scenario: Quick Search finds a dashboard with no project in view
    Given no project is in view, and I hold "analytics:view" across the organization
    When I type "money" in Quick Search
    Then I see "Where the money goes", and choosing it opens it in its project

  @integration
  Scenario: Quick Search keeps its other results without the dashboard list
    Given an evaluator "Money checker"
    And the dashboard list is still being read, or could not be read
    When I type "money" in Quick Search
    Then I see "Money checker"

  @integration
  Scenario: Quick Search follows a dashboard's create, rename and delete at once
    Given Quick Search has already read the organization's dashboards
    When I create, rename or delete a dashboard from its project's Dashboards
    Then the organization's dashboards are read again

  @integration
  Scenario: Recent tells two dashboards of one name apart
    Given I opened two dashboards named "Where the money goes" from Quick Search
    When I open Quick Search with nothing typed
    Then each one under Recent still names its project

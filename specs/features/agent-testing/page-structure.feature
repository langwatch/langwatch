Feature: The Agent Testing page
  As a person who tests an agent
  I want one page with the scenarios and the results side by side in tabs
  So that I do not move between several pages to do one job

  Background: the shape of the page.
    Agent Testing is one page. Its header holds the page title on the far left
    and the tabs in the middle, on one line. The content of the selected tab
    starts directly under that line. With a run plan open the title reads the
    name of that plan instead.

    The header carries no action. Every action sits in the section header above
    the table it acts on, so the entry point is beside what it writes into.

  # --- Reaching the page ---

  @integration
  Scenario: The Agent Testing page opens
    When the Agent Testing address is opened
    Then the page is shown with its header and its tabs

  @integration
  Scenario: While access is still being read the page shows it is loading
    Given the person's access has not been read yet
    When the Agent Testing address is opened
    Then a loading screen is shown, never an empty page

  @integration
  Scenario: The main menu shows one Agent Testing item
    When the main menu is read
    Then one item named "Agent Testing" is shown
    And no Simulations group is shown

  @integration
  Scenario: Quick Search offers Agent Testing
    When Quick Search is opened and "agent testing" is typed
    Then Quick Search offers the Agent Testing page
    And Quick Search offers neither Simulations nor Scenarios, because they
        lead to the same runs by another route

  @integration
  Scenario: A person without permission to read scenarios cannot open the page
    Given a person without permission to read scenarios
    When the Agent Testing address is opened
    Then the page is refused

  # --- The header ---

  @integration
  Scenario: The header holds the title and the tabs on one line
    Given the Agent Testing page is open
    When the header is read
    Then "Agent Testing" is on the far left
    And the tabs "Scenarios" and "Results" are in the middle
    And the header spans the full width of the page

  @integration
  Scenario: The title reads the run plan while one is open
    Given the Agent Testing page is open on a run plan named "Checkout"
    When the header is read
    Then "Checkout" is on the far left
    And what the plan is reads small and muted beside it
    And the tabs are still in the middle
    When the plan is left
    Then "Agent Testing" is on the far left again

  @integration
  Scenario: A long run plan name stays on one line
    Given the Agent Testing page is open on a run plan with a long name
    When the header is read
    Then the name is cut with an ellipsis rather than wrapped
    And the full name reads on hover
    And what the plan is still reads in full beside it

  @integration
  Scenario: Each tab name carries how many rows it holds
    Given the Agent Testing page is open
    When the header is read
    Then "Scenarios" carries the number of scenarios
    And "Results" carries the number of run plans

  @unit
  Scenario: The number beside the Scenarios tab counts what the suite rail can reach
    Given a project with two scenarios filed in a listed suite and one filed in no listed suite
    When the number beside "Scenarios" is worked out
    Then only the two filed scenarios are counted

  @unit
  Scenario: The number beside the Results tab counts what the Test Runs list holds
    Given a project with one test suite, one run plan and one throwaway suite of the command line
    When the number beside "Results" is worked out
    Then only the run plan is counted
    And the Test Runs list holds the same rule, so the two can never disagree

  @integration
  Scenario: The selected tab is underlined on the header's own border
    Given the Agent Testing page is open
    Then the tabs run the full height of the header
    And the underline of the selected tab sits on the header's bottom border

  @integration
  Scenario: The header carries no action on either tab
    Given the Agent Testing page is open on the Scenarios tab
    Then the header offers no action
    When the Results tab is chosen
    Then the header still offers no action

  # --- The content column ---

  @integration
  Scenario: The content is held to a column and centred on the page
    Given the Agent Testing page is open on a wide window
    When the scenarios and the results are read one after the other
    Then the content of each is held to one readable column
    And the column is centred in the space beside the rail
    And no blank strip is reserved on the right

  @integration
  Scenario: A surface with no rail takes the width the rail would have used
    Given the Agent Testing page is open on the Results tab
    Then the list of run plans reserves no space for a rail
    And it is centred on the page
    And it is held to a wider column than a surface that has a rail beside it

  # --- Addresses ---

  @integration
  Scenario: The selected tab, suite and period are held in the address
    Given the Agent Testing page is open
    When a test suite is chosen in the rail and the period is changed
    Then the address names the tab, the suite and the period
    And opening that address again restores the same view

  @integration
  Scenario: An address naming a suite that does not exist degrades to the first one
    Given a project with test suites
    When an address naming a suite that was archived is opened
    Then the first suite of the rail is opened instead
    And the page does not render broken

  @integration
  Scenario: Choosing a suite in the rail does not reload the page
    Given a run is streaming into the page
    When another test suite is chosen in the rail
    Then the address changes
    And the live connection is not dropped
    And the streaming run keeps updating

  @integration
  Scenario: A saved simulations address opens in Agent Testing
    When a saved simulations address is opened
    Then the person is sent to the Agent Testing address that shows the same thing
    And the old simulations page is not shown, not even for a frame

  @unit
  Scenario: Every simulations address has an Agent Testing address
    Given a simulations address for the run history, the scenario library, a run plan, a run set, a batch or one run
    When it is read as an Agent Testing address
    Then the same plan, set, batch or run is what opens
    And the period, the grouping, an open drawer and the tab key of a handoff travel with it

  @unit
  Scenario: The addresses the platform hands out are Agent Testing addresses
    Given the scenario library, the CLI, the MCP server and Langy ask the platform for the address of a run set, a batch, a run, a scenario or a run plan
    When the platform answers
    Then the address is under /agent-testing

  # --- Empty project ---

  @integration
  Scenario: A project with no scenarios shows what to do first
    Given a project with no scenarios and no runs
    When the Agent Testing page is opened
    Then an empty state explains what a scenario is
    And it offers to create the first one

Feature: Connected agents in the product
  As a person who runs simulations
  I want to see the agents my team connected from code and pick them
  So that I can run a suite against a process that is running right now

  # The screens of ADR-128: the agents page, the agent drawer, the run
  # dialog target picker and the run settings of a finished run. The
  # platform already answers with the environment, the status, the
  # instances, the owner and the declared parameters of every agent.
  #
  # @see dev/docs/adr/128-connected-agents.md
  # @see specs/agents/connected-agents.feature

  Background:
    Given a project with connected agents registered from code

  # ---------------------------------------------------------------------------
  # The agents page
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Every connected agent is a card of the agents page
    Given "support-agent" is registered in "production" and in "development"
    When the agents page reads the project
    Then one card is drawn for each of them
    And each card names the agent and its own environment

  @integration
  Scenario: The environment reads in a colour of its own
    Given "support-agent" in "production", in "development" and in "staging"
    When the cards are drawn
    Then "production" and "development" read in two different colours
    And "staging" reads in the neutral colour

  @integration
  Scenario: A connected agent card carries the robot icon
    Given a connected agent on the agents page
    When the card is drawn
    Then the icon at the top left of the card is the robot one

  @integration
  Scenario: An online agent reads how many instances hold it
    Given "support-agent" in "production" has three connected instances
    When the card is drawn
    Then the header of the card reads "Online" beside a green dot
    And the presence carries "Online · 3 instances"
    And the card reads "3 instances"

  @integration
  Scenario: An agent with one instance reads it in the singular
    Given "support-agent" in "production" has one connected instance
    When the card is drawn
    Then the presence carries "Online · 1 instance"

  @integration
  Scenario: An offline agent reads when it was last seen
    Given "support-agent" in "production" has no connected instance
    And it was last seen two hours ago
    When the card is drawn
    Then the header of the card reads "Offline" beside a grey dot
    And the presence carries "Offline · last seen 2 hours ago"

  @integration
  Scenario: A personal development agent reads its owner
    Given "support-agent" in "development" belongs to a person
    When the card is drawn
    Then it carries a chip with the owner's name

  @integration
  Scenario: A card the reader cannot choose says who holds it
    Given "support-agent" in "development" belongs to another person
    When the card is drawn
    Then it carries a chip with the owner's name
    And the chip says only that person can run the agent
    And the chip takes the tab order, so the reason is reachable by keyboard

  @integration
  Scenario: A card the reader can choose carries no refusal
    Given "support-agent" in "development" belongs to the reader
    When the card is drawn
    Then it carries a chip with the owner's name
    And the chip says nothing about who can run the agent
    And the chip stays out of the tab order

  @integration
  Scenario: A shared development agent reads the machine that holds it
    Given "support-agent" in "development" belongs to no person and names a machine
    When the card is drawn
    Then it carries a chip with the machine name

  @integration
  Scenario: A card names the SDK and leaves the parameters to the drawer
    Given "support-agent" registered from the Python SDK with a "model" parameter
    When the card is drawn
    Then it names the SDK and its version
    And it does not name the "model" parameter

  @integration
  Scenario: A click on the card opens the connected agent
    Given a connected agent on the agents page
    When its card is clicked
    Then the connected agent drawer is opened for that agent

  @integration
  Scenario: The card menu opens the agent and deletes it
    Given a connected agent on the agents page
    When the menu of the card is opened
    Then it offers to open the agent and to delete it
    And the menu is drawn above the cards, never cut by the card

  # Connecting from code is the way in, so it leads the new agent flow
  # instead of standing as a block on the page. The drawer leads with the
  # agent-first setup: a prompt for the reader's own coding agent, Langy,
  # or the guide; the snippets below are for the reader who pastes it in
  # themselves.

  @integration
  Scenario: Connect from code is the first choice of the new agent flow
    Given the new agent flow is open
    When the choices are drawn
    Then "Connect from Code" stands first, before the other agent kinds
    And a green dot stands before the words, the one an online agent wears

  @integration
  Scenario: Connect from code opens the connect drawer
    Given the new agent flow is open
    When "Connect from Code" is chosen
    Then the connect drawer opens
    And no stored agent kind is selected

  @integration
  Scenario: The connect drawer leads with the agent setup
    Given the connect drawer is open
    When it is drawn
    Then the agent setup control comes first
    And it carries the connect-agent surface

  @integration
  Scenario: The connect drawer offers the snippets and listens
    Given the connect drawer is open
    When it is drawn
    Then it offers a Python snippet and a TypeScript snippet
    And it shows that it is listening for the agent

  @integration
  Scenario: The connect snippets are syntax highlighted
    Given the connect drawer is open
    When it is drawn
    Then the install line is highlighted as a shell command
    And each snippet is highlighted as its own language
    And the highlight follows the app color mode
    And a long line scrolls sideways instead of being cut

  # An agent name is any text of up to 64 characters. Written into the snippet
  # as it stands, a quote or a line break would end the literal early, and the
  # code the reader copies would not be the code the page shows.
  @unit
  Scenario: A snippet carries the agent name as written
    Given an agent whose name holds a quote, a backslash or a line break
    When the snippet for it is built
    Then the name stays inside its string literal in both languages

  @unit
  Scenario: A snippet declares a name the language accepts
    Given an agent named only with digits, or named as a keyword of the language
    When the snippet for it is built
    Then the snippet declares the example name instead

  @integration
  Scenario: An empty agents page still opens the new agent flow
    Given the project has no agent of any kind
    When the agents page is drawn
    Then a control opens the new agent flow

  # ---------------------------------------------------------------------------
  # The agent drawer
  # ---------------------------------------------------------------------------

  # The description of a parameter is written where the parameter is declared,
  # so the drawer does not repeat it.
  @integration
  Scenario: The drawer lists the parameters the agent declares
    Given a connected agent that declares "model" with two options and a default
    When its drawer is open
    Then the parameters section names the parameter, its type and its default, with its options in the parameter's info
    And the section does not show the parameter's description

  @integration
  Scenario: The connected agent drawer lists parameters from the registered input schema
    Given a connected agent whose code registered a "tier" with options gold and silver and a list of "users" entities
    When its drawer is open
    Then the parameters section lists "tier" with its default from the code and its options in its info
    And "users" reads as a list whose fields are listed indented below it
    And no default can be edited, and the section says defaults come from the code

  @integration
  Scenario: The drawer lists the instances that hold the agent
    Given a connected agent with one connected instance
    When its drawer is open
    Then the instances table names the hostname, the label, the process id and the time it connected

  @integration
  Scenario: The drawer edits nothing the process registered
    Given a connected agent
    When its drawer is open
    Then no field for the name, the environment or the parameters is offered
    And a Close button sits at the bottom right of the drawer

  @integration
  Scenario: An offline agent says on hover why it cannot be tested
    Given an offline connected agent
    When the pointer rests on the Test button
    Then a tooltip says the agent is offline and to start the process that runs it to be able to test it

  @integration
  Scenario: The drawer sends one test turn to the agent
    Given an online connected agent
    When a message is typed and the test is started
    Then the agent's answer is shown with the instance that served it

  # ---------------------------------------------------------------------------
  # The run dialog and the target selector
  # ---------------------------------------------------------------------------

  @integration
  Scenario: The target picker marks an online agent and an offline one
    Given one connected agent online and one offline
    When the run dialog is open
    Then the online agent is marked online and the offline one offline

  @integration
  Scenario: The target picker reads the environment of a connected agent
    Given "support-agent" in "production"
    When the run dialog is open
    Then the card reads "support-agent · production"

  @integration
  Scenario: A teammate's development agent is drawn disabled
    Given a development agent that belongs to another person
    When the run dialog is open
    Then that agent is drawn beside the others
    And it cannot be chosen

  @integration
  Scenario: A teammate's development agent says why on hover
    Given a development agent that belongs to another person
    When the pointer rests on its card
    Then it says only its owner can run it, naming the owner

  @integration
  Scenario: An offline connected agent cannot be chosen as a run target
    Given a connected agent no process is holding
    When the run dialog is open
    Then that agent is drawn beside the others
    And it cannot be chosen

  @integration
  Scenario: An offline connected agent says why on hover
    Given a connected agent no process is holding
    When the pointer rests on its card
    Then it says the agent is offline and to start the process that runs it to be able to select it

  @integration
  Scenario: The scenario target selector draws an offline agent disabled
    Given a connected agent no process is holding and an HTTP agent
    When the target selector of a scenario run is open
    Then the connected agent cannot be picked
    And the HTTP agent can

  @integration
  Scenario: The dialog warns when the chosen agent is offline
    Given an offline connected agent is chosen
    When the run dialog is drawn
    Then it warns that no process is running the agent

  # ---------------------------------------------------------------------------
  # The results of a run
  # ---------------------------------------------------------------------------

  @integration
  Scenario: A target label carries the environment and the owner
    Given a run against "support-agent" in "development" owned by a person
    When the run settings are drawn
    Then the target reads "support-agent · development (Ana)"

  @integration
  Scenario: The run settings name the instance that served a target
    Given a run whose target was served by one instance
    When the run settings are drawn
    Then the target line names that instance

  @integration
  Scenario: A target served by no connected instance names none
    Given a run against an HTTP agent
    When the run settings are drawn
    Then the target line names no instance

@agent
Feature: Scenario Connector agent
  A Scenario Connector is an agent type LangWatch hosts: the user writes only how to reach
  their own API, as a call block and optional setup and teardown blocks. Decided in ADR-194.

  @integration
  Scenario: A connector agent is created through the agent REST API
    Given a call block, a setup block, a teardown block and two secret names
    When a connector agent is created through POST /api/v1/agents
    Then it answers 201 with type "connector" and the config as sent
    And a read of the agent answers the same config

  @unit
  Scenario: A connector agent needs a call block
    Given a connector config with no call block
    When it is parsed
    Then it is refused

  @unit
  Scenario: A connector block is Python and at most 64 KiB
    Given a connector block in another language, or with no code, or with code over 64 KiB
    When the config is parsed
    Then it is refused

  @unit
  Scenario: A connector names its secrets by their project secret names
    Given a connector config whose secret names include one that is not capital letters, digits and underscores
    When it is parsed
    Then it is refused

  @unit
  Scenario: A connector's call timeout is at most 300 seconds
    Given a connector config whose call timeout is over 300 seconds
    When it is parsed
    Then it is refused, so the editor shows the limit instead of the run cutting it silently

  @unit
  Scenario: A connector's call timeout is at least 6 seconds
    Given a connector config whose call timeout is under 6 seconds
    When it is parsed
    Then it is refused, since the block runs 5 seconds under its budget

  @unit
  Scenario: A connector config keeps every field it is saved with
    Given a connector config with setup, call, teardown, secret names and a timeout
    When it is parsed for the connector agent type
    Then every field is kept

  @unit
  Scenario: A stored connector config with a fixtures dataset still parses and keeps it
    Given a connector config stored with a fixturesDatasetId
    When it is read
    Then the fixturesDatasetId is kept, so a save writes it back unchanged

  @unit
  Scenario: A connector config declares no run parameters or fixture types
    Given a connector config stored with run parameters and fixture types
    When it is parsed for the connector agent type
    Then neither is kept, since a connector's inputs come from its blocks' typed code

  # The editor (ADR-194 phase 2) sits behind the release_scenario_connector_steps flag, which runs
  # check too; on by default, kept as an operator's kill switch.
  Rule: The connector editor

    @integration
    Scenario: The new agent flow offers a Scenario Connector while its flag is on
      Given the project's release_scenario_connector_steps flag is on
      When a user opens the new agent flow
      Then a Scenario Connector card is offered after Code Agent
      And choosing it opens the connector editor

    @integration
    Scenario: The new agent flow hides the Scenario Connector while its flag is off
      Given the project's release_scenario_connector_steps flag is off
      When a user opens the new agent flow
      Then no Scenario Connector card is offered

    @integration
    Scenario: The connector editor says connectors are not enabled while its flag is off
      Given the project's release_scenario_connector_steps flag is off
      When the connector editor is opened by its address
      Then it says Scenario Connector agents are not enabled for this project
      And it offers no form and no save

    @integration
    Scenario: A user writes a connector's blocks, picks its secrets and timeout, and creates it
      Given a project with the secrets SHOP_ADMIN_KEY and OTHER_KEY
      When a user names a new connector and writes its call, setup and teardown blocks
      And picks SHOP_ADMIN_KEY and a 30 second timeout
      And creates it
      Then a connector agent is created with that call, setup and teardown code
      And it names only SHOP_ADMIN_KEY and a timeout of 30000 ms

    @integration
    Scenario: Reopening a connector loads its saved config
      Given a saved connector with setup, call and teardown code, a secret and a timeout
      When a user opens it from the Agents page
      Then the editor shows each block's code, the picked secret and the timeout
      And saving it unchanged updates the agent with the same config

    @integration
    Scenario: The connector editor offers no fixtures dataset, and a saved one is kept on save
      Given a saved connector stored with a fixturesDatasetId
      When a user opens it in the connector editor
      Then the editor offers no fixtures dataset field
      And saving it writes the fixturesDatasetId back unchanged

    @unit
    Scenario: The connector editor form no longer carries run parameters or fixture types
      Given a saved connector stored with run parameters and fixture types
      When its editor form is seeded from it and saved
      Then the save writes neither run parameters nor fixture types

    @unit
    Scenario: Reopening a connector whose saved config no longer parses keeps its blocks
      Given a saved connector config the schema now refuses, for example one naming 51 secrets
      When its editor form is seeded from it
      Then the form holds its call, setup and teardown code and its picks, not the starter code

    @integration
    Scenario: A connector whose saved config cannot be read shows the error and nothing to save
      Given a saved connector whose read fails
      When a user opens it
      Then the editor shows the failure with "Try again", which reads the connector again
      And it shows no form and no Save, so the stored config cannot be overwritten

    @integration
    Scenario: A connector editor cannot be closed while its save is in flight
      Given a user has saved a connector and the save has not answered
      Then Cancel and the drawer's close button are disabled

    @integration
    Scenario: A connector save that answers after its editor closed closes nothing
      Given a user saved a connector and its editor closed before the save answered
      When the save answers
      Then neither the editor's onSave nor its onClose is called
      And a save that answers while its editor is still open closes it and reports the agent

    @integration
    Scenario: A connector agent's card opens its editor
      Given the Agents page lists a connector agent
      When a user opens or edits its card
      Then the connector editor opens on that agent

    @integration
    Scenario: Every block collapses to its title, Call open by default
      Given a saved connector with a written setup block and no teardown block
      When a user opens it in the connector editor
      Then each block shows its step, name and purpose on one header row, with Edit and a collapse chevron
      And Call and the written Setup show open with their code, and Teardown shows collapsed
      And opening Teardown shows its starter and collapsing Call hides its code

    @unit
    @integration
    Scenario: A trimmed preview says how many lines are hidden and expands in place
      Given a saved connector whose call block has imports above its __call__ and more lines below it
      When a user opens it in the connector editor
      Then the call block's preview shows a row "Show N lines above" and a row "Show N more lines"
      And each row names the call block in its accessible name
      When the user clicks "Show N lines above"
      Then those lines appear in place above the snippet and that row is gone
      And the row below is still there until it is clicked too
      And a block that fits its preview shows neither row
      And an expanded preview shows a "Show fewer lines" row that folds it back to the trimmed window
      And editing the block's code folds the preview back to its trimmed window

    @integration
    Scenario: Clicking a block's code opens its editor
      Given a saved connector with a call block
      When a user clicks the call block's code
      Then the call block's code editor opens, the same as its Edit action
      But clicking the preview's Copy button does not open the editor
      And selecting text in the code does not open the editor

    @integration
    Scenario: Setup and teardown are always there as pass-throughs
      Given a saved connector with no teardown block
      When a user opens it in the connector editor
      Then Teardown shows its pass-through starter code with an Edit action
      And no block offers an Add or a Remove action
      And a new connector starts Setup and Teardown on their pass-through starters, typed per block

    @unit
    @integration
    Scenario: An untouched setup or teardown does not run
      Given a connector whose setup and teardown are still their pass-through starters, or blank
      When it is saved
      Then the stored config has no setup and no teardown block, so a run starts no sandbox for them
      And a setup or teardown the user wrote is saved as written

    # Parameters come from the blocks' typed code (ADR-226): the editor shows them, never edits them.
    @integration
    Scenario: Parameters show read-only from the code with the step that defines them
      Given a user editing a connector whose setup and call blocks take tier: Literal["free", "gold"] = "free"
      When they close the code editor
      Then the editor derives the schema of the unsaved blocks
      And the Parameters section lists tier as a string with the options free and gold, the default free, and its info says it is defined in setup
      And nothing in the section can be edited

    @integration
    Scenario: A code error shows at the block it names, with its line
      Given a saved typed connector whose parameters were read from its code
      When a user edits the call block to code with a syntax error on line 3 and closes the code editor
      Then the call block shows an error naming line 3, with a "Fix in editor" action
      And the call block's preview shows line 3 highlighted
      And the Parameters section says only that the last parameters read are shown
      And the parameters read last are still listed

    @integration
    Scenario: A block's error opens it once, then the reader's toggle wins
      Given a collapsed block
      When a code error appears on it
      Then the block opens
      And the reader can collapse it again while the error stays

    @integration
    Scenario: A code error with no earlier parameters says only the error
      Given a user writing a new connector whose blocks have declared no parameters yet
      When they close the code editor on a block with a code error
      Then the block shows an error naming its line, with a "Fix in editor" action
      And the Parameters section does not say that the last parameters read are shown
      And the section does not say there are no parameters yet

    @unit
    Scenario: A block can use Literal and BaseModel without importing them
      Given a block that uses Any, Literal, Optional, TypedDict, BaseModel and Field with no import
      When its parameters are derived
      Then the derive reads them, and an error in the block names the user's own line
      And at run time the block runs, its traceback lines the user's own
      And a block that imports them itself still works

    @integration
    Scenario: No hand-written schema editor
      Given a user writing a new connector whose blocks declare no parameters
      When they open the connector editor
      Then the Parameters section offers no way to add, name, type or describe a parameter
      And it says how to declare a parameter in a block's code

    @integration
    Scenario: A connector with no call code is not saved
      Given a new connector whose call block holds only whitespace
      When the user saves it
      Then the call block says it needs code
      And no agent is created

    @integration
    Scenario: A connector naming a secret outside the secret name pattern is not saved
      Given a project secret named "legacy_token"
      When a user picks it for a new connector and saves
      Then the secrets field says a secret name is capital letters, digits and underscores
      And no agent is created

  # Typed blocks (ADR-226): a block's run parameters are what its Code.__call__ takes after input,
  # typed and defaulted in code, merged across blocks with the SDK's rules. Defaults live in code.
  Rule: Run parameters typed in the blocks' code

    @unit
    Scenario: A typed block gets validated params
      Given a setup block whose __call__ takes tier: Literal["free", "gold"] = "free" after input
      When it runs with the params tier "gold", or with no tier
      Then its code is called with tier "gold", or with its code default "free"

    @unit
    Scenario: A wrong param value fails the block naming the field
      Given a setup block whose __call__ takes tier: Literal["free", "gold"] = "free" after input
      When it runs with the params tier "platinum"
      Then the block fails before its code runs, with an error naming "tier"

    @unit
    Scenario: An untyped block runs as before
      Given a block whose __call__ takes only input
      When it runs
      Then the code runner gets the block's code unchanged after one prelude line, with the typed-block check after it
      And that check leaves the block as written without importing the SDK

    # The code runner starts a fresh interpreter for every derive and block run, so the whole SDK
    # (its tracing, REST client and prompts) once took 7 to 10 s to import and ran a derive out of time.
    @unit
    Scenario: Reading a typed block imports only the SDK's connector code
      Given a fresh interpreter
      When it imports the SDK's connector block module
      Then no tracing, REST client, prompt or connected-agent client module is imported

    @unit
    Scenario: Saving typed blocks stores the merged schema
      Given a setup block taking tier: str = "free" and a call block taking tier: str = "free" and retries: int = 2
      When the connector is saved
      Then its config stores one input schema with tier and retries, its hash, and which blocks use each
      And the agent's input schema reads as that schema

    @unit
    Scenario: A block can read secrets and params at import
      Given a block that reads secrets and params above its class
      When its parameters are derived
      Then the derive reads the block's typed parameters

    @unit
    Scenario: The derive imports the blocks with no secrets, state or params
      Given a connector with setup, call and teardown blocks and a picked secret
      When its schema is derived
      Then the code runner gets the three blocks in run order and no secret, state, params or run key

    @unit
    Scenario: Conflicting types across blocks refuse the save
      Given a setup block taking tier: str and a call block taking tier: int
      When the connector is saved
      Then the save is refused with a message naming tier and the setup and call blocks
      And nothing is stored

    @unit
    Scenario: Code that doesn't parse shows its line
      Given a saved typed connector whose call block is edited to code with a syntax error on line 3
      When it is saved
      Then the save is kept with the input schema from the last good derive
      And the config names the call block and line 3 as why the schema was not derived

    @unit
    Scenario: A derive timeout keeps the last schema
      Given a saved typed connector
      When it is saved and the derive runs out of its time
      Then the last input schema is kept and the config flags that the derive timed out

    @unit
    Scenario: Reading the blocks is limited to 30 seconds
      Given a saved typed connector
      When it is saved and the code runner reports the blocks passed their time limit
      Then the runner was given a 30 second limit
      And the config says "Reading the blocks did not finish within 30 s."

    @unit
    Scenario: A connector whose blocks take only input declares no inputs
      Given a connector whose blocks take only input
      When it is saved
      Then no input schema is stored and the agent declares no inputs

    @unit
    Scenario: The editor derives the schema of blocks it has not saved
      Given a user editing a connector's blocks
      When the editor asks for their schema
      Then it gets each block's schema and the merged one, and nothing is stored

    @unit
    Scenario: A typed connector's run gets no defaults from the platform
      Given a saved typed connector whose code defaults tier to "free" and takes a users list
      When a run reads what it declares
      Then tier and users are declared with their types and options but no default
      And only the block's code fills what the scenario left out

    @unit
    Scenario: The agent view shows a typed connector's code defaults
      Given a saved typed connector whose code defaults tier to "free" with the options free and gold, and requires region
      When the agent view reads what it declares
      Then tier shows its options and the default "free", for a run dialog to show read-only
      And region shows as required with no default

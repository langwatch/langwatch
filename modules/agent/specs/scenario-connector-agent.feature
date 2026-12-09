@agent
Feature: Scenario Connector agent
  A Scenario Connector is an agent type LangWatch hosts: the user writes only how to reach
  their own API, as a call block and optional setup and teardown blocks. Decided in ADR-194.

  @integration
  Scenario: A connector agent is created through the agent REST API
    Given a call block, a setup block, a teardown block, two secret names and a fixture type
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
    Given a connector config with setup, call, teardown, secret names, fixture types and a timeout
    When it is parsed for the connector agent type
    Then every field is kept

  # Fixture types (decision 2026-12-02, scenario params as fixtures): each schema's defaults are the
  # factory that fills the fields a scenario leaves out. They replace the fixtures dataset.
  Rule: Fixture types a connector declares

    @unit
    Scenario: A connector declares fixture entity types, each with a JSON Schema
      Given a connector config declaring a "users" list type and a "project" single type
      When it is parsed
      Then both types are kept with their names, list flags, descriptions and schemas

    @unit
    Scenario: A fixture schema uses only the supported JSON Schema keywords
      Given a fixture schema with a keyword outside type, description, default, enum, properties, required and items
      And other schemas with properties on a non-object, items on a non-array, a required name they do not list, or more than 8 levels
      When the config is parsed
      Then it is refused

    @unit
    Scenario: A fixture schema's default fits its own schema
      Given a fixture schema whose "role" default is a number where the schema says string
      When the config is parsed
      Then it is refused at that default

    @unit
    Scenario: A fixture type cannot share a name with a run parameter
      Given a connector config declaring "users" as both a run parameter and a fixture type
      When it is parsed
      Then it is refused

    @unit
    Scenario: A connector declares at most 20 fixture types and 64 KiB of them
      Given a connector config with 21 fixture types, or fixture types over 64 KiB together, or two of one name
      When it is parsed
      Then it is refused

    @unit
    Scenario: Filling a fixture copies at most 64 KiB of defaults
      Given a fixture type whose nested list defaults multiply as they fill
      When the config is parsed, or a fixture is filled from that type
      Then it is refused once the copied defaults pass 64 KiB, before the fill is built

    @unit
    Scenario: A stored connector config with a fixtures dataset still parses and keeps it
      Given a connector config stored with a fixturesDatasetId
      When it is read
      Then the fixturesDatasetId is kept, so a save writes it back unchanged

    @unit
    Scenario: A connector's declared fixture types are read per entry
      Given a stored connector config with one readable fixture type, one unreadable, one repeated and one named like a run parameter
      When its declared fixture types are read
      Then only the readable one is returned
      And an agent that is not a connector declares none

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
      When a user names a new connector, writes its call block, adds a setup and a teardown block
      And picks SHOP_ADMIN_KEY and a 30 second timeout
      And creates it
      Then a connector agent is created with that call, setup and teardown code
      And it names only SHOP_ADMIN_KEY and a timeout of 30000 ms

    @integration
    Scenario: Reopening a connector loads its saved config
      Given a saved connector with setup, call and teardown code, a secret, a fixture type and a timeout
      When a user opens it from the Agents page
      Then the editor shows each block's code, the picked secret, the fixture type read only and the timeout
      And saving it unchanged updates the agent with the same config

    @integration
    Scenario: The connector editor offers no fixtures dataset, and a saved one is kept on save
      Given a saved connector stored with a fixturesDatasetId
      When a user opens it in the connector editor
      Then the editor offers no fixtures dataset field
      And saving it writes the fixturesDatasetId back unchanged

    @unit
    Scenario: The connector editor form keeps a saved connector's fixture types
      Given a saved connector with fixture types
      When its editor form is seeded from it and saved
      Then the save writes the stored fixture types back unchanged
      And a new connector with none saves no fixtureTypes key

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
      Given a saved connector with a setup block and no teardown block
      When a user opens it in the connector editor
      Then each block shows its step, name and purpose on one header row, its actions on the right
      And Setup shows collapsed and Call shows open with its code
      And Call has no Remove action
      And opening Setup shows its code preview and collapsing Call hides its code

    @integration
    Scenario: A block not added offers only its Add action
      Given a saved connector with a setup block and no teardown block
      When a user opens it in the connector editor
      Then Teardown shows its title and an "Add teardown" action
      And no "Added" or "Not added" badge is shown

    # Parameters come from the blocks' typed code (ADR-226): the editor shows them, never edits them.
    @integration
    Scenario: Parameters show read-only from the code with Used by
      Given a user editing a connector whose setup and call blocks take tier: Literal["free", "gold"] = "free"
      When they close the code editor
      Then the editor derives the schema of the unsaved blocks
      And the Parameters section lists tier as a string with the options free and gold, the default free, used by Setup and Call
      And nothing in the section can be edited

    @integration
    Scenario: A code error shows above the parameters naming the block and line
      Given a saved typed connector whose parameters were read from its code
      When a user edits the call block to code with a syntax error on line 3 and closes the code editor
      Then an error above the parameters names the call block and line 3, with a "Fix in editor" action
      And it says the last parameters read are shown
      And the call block's preview shows line 3 highlighted
      And the parameters read last are still listed

    @integration
    Scenario: A legacy connector's parameters show read-only
      Given a saved connector with a run parameter "tier" with options gold and silver, a list fixture type "users" and blocks that take only input
      When a user opens it in the connector editor
      Then the Parameters section lists "users" as a list of objects and "tier" with its options, read only
      And it says they were declared in the old editor and that adding types in code changes them
      And saving without an edit writes the fixture types back as stored and leaves the run parameters out, so the stored list is kept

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
      Then the code runner gets the block's code unchanged, line for line, with the typed-block check after it
      And that check leaves the block as written without importing the SDK

    @unit
    Scenario: Saving typed blocks stores the merged schema
      Given a setup block taking tier: str = "free" and a call block taking tier: str = "free" and retries: int = 2
      When the connector is saved
      Then its config stores one input schema with tier and retries, its hash, and which blocks use each
      And the agent's input schema reads as that schema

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
    Scenario: A legacy connector keeps its declared parameters
      Given a connector whose blocks take only input, with run parameters and fixture types
      When it is saved
      Then no input schema is stored and its run parameters and fixture types are kept
      And the agent's input schema reads from them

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
      And no fixture type is declared, so only the block's code fills what the scenario left out

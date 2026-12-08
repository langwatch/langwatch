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
      Then the editor shows each block's code, the picked secret, the fixture type and the timeout
      And saving it unchanged updates the agent with the same config

    @integration
    Scenario: A user declares a fixture type in the connector editor
      Given a user writing a new connector
      When they add a fixture type named "users", mark it a list, describe it and write its schema
      And create the connector
      Then the connector is created with that fixture type and its schema

    @integration
    Scenario: The connector editor offers no fixtures dataset, and a saved one is kept on save
      Given a saved connector stored with a fixturesDatasetId
      When a user opens it in the connector editor
      Then the editor offers no fixtures dataset field
      And saving it writes the fixturesDatasetId back unchanged

    @integration
    Scenario: An invalid fixture type schema shows its error on the row
      Given a user adds a fixture type whose schema is not valid JSON, or lists properties on a non-object
      When they save the connector
      Then that fixture type's row shows the problem
      And no agent is created

    @unit
    Scenario: The connector editor form keeps a saved connector's fixture types
      Given a saved connector with fixture types
      When its editor form is seeded from it and saved without touching them
      Then the save writes the stored fixture types back unchanged
      And edited rows save as checked fixture types, while a new connector with none saves no fixtureTypes key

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
    Scenario: Setup and teardown collapse to their title
      Given a saved connector with a setup block and no teardown block
      When a user opens it in the connector editor
      Then Setup shows collapsed with "Added" and Teardown collapsed with "Not added"
      And the call block shows its code
      And opening Setup shows its code preview

    @integration
    Scenario: Run parameters and fixture types show as one Parameters section
      Given a saved connector with a run parameter "tier" with options gold and silver and a list fixture type "users"
      When a user opens it in the connector editor
      Then one "Parameters" section lists "tier" with its options and "users" as a list of objects
      And no "Fixture types" or "Run parameters" heading is shown

    @integration
    Scenario: A default set in the Parameters section is saved where runs read it
      Given a saved connector with a run parameter "tier" with options gold and silver and a list fixture type "users"
      When a user picks "gold" as the default of "tier" and saves
      Then the saved run parameter "tier" has the default "gold"
      And the fixture types are saved as stored

    @integration
    Scenario: A connector saved before the merge saves back unchanged
      Given a saved connector with run parameters and fixture types
      When a user opens it in the connector editor and saves without an edit
      Then the fixture types are saved as stored and the run parameters are left out, so the stored list is kept
      And the stored config is otherwise written back unchanged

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

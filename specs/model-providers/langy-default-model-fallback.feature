Feature: Langy reads the Default model when its own column is unset
  As an organization admin
  I want the Default models table to show the model Langy really runs on
  So that an unset Langy column does not read "Not configured" while Langy works

  # unsetRoleFallbackKeys in the model-provider contract is the one source of truth: Langy reads
  # the Default model, then the New prompt model override it read before the Langy column existed.
  # The resolver, the defaults snapshot, the table and the drawer all read it, so they agree.

  Background:
    Given an organization with a project

  @unit
  Scenario: The Langy role falls back to the Default role when unset
    Given the model feature registry
    Then the LANGY role falls back to the DEFAULT role when unset

  @unit
  Scenario: An unset Langy column resolves to the Default model
    Given the Langy column is not set at any scope
    And the Default column is set at the organization
    When the project's "langy.chat" model is resolved
    Then it resolves to the organization's Default model

  @unit
  Scenario: An unset Langy with no Default model keeps the New prompt model
    Given the Langy and Default columns are not set at any scope
    And the New prompt model override is set at the project
    When the project's "langy.chat" model is resolved
    Then it resolves to the New prompt model override

  @unit
  Scenario: A Default at any scope wins over the New prompt model override for Langy
    Given the Langy column is not set at any scope
    And the New prompt model override is set at the project
    And the Default column is set at the organization
    When the project's "langy.chat" model is resolved
    Then it resolves to the organization's Default model
    # Before the Langy column read the Default, the project's New prompt model won here.

  @unit
  Scenario: Langy is refused when its only Default is a model Langy cannot run
    Given the Langy column and the New prompt model override are not set at any scope
    And the only Default model refuses the reasoning effort Langy sends
    When the project's "langy.chat" model is resolved
    Then it is refused as restricted for the feature, naming that Default model
    # Before, the turn started on that model and failed at the provider.

  @unit
  Scenario: The saved Langy default steps over a Default model Langy cannot run
    Given the project's Default model refuses the reasoning effort Langy sends
    And the organization's Default model accepts it
    When the project's saved default for "langy.chat" is read
    Then it is the organization's Default model

  @unit
  Scenario: Langy's alternate model is one Langy can run
    Given the project's Langy provider is unavailable
    And the organization's Default model refuses the reasoning effort Langy sends
    When an alternate model for "langy.chat" is looked up past the project
    Then that model is not offered

  @unit
  Scenario: The drawer's Langy row inherits only a model Langy can run
    Given the config being edited picks a Default model Langy cannot run
    And a wider scope has a Default model Langy can run
    When I look at the Langy row's inherit entry
    Then it inherits the wider scope's Default model

  @unit
  Scenario: Langy refuses when neither Langy nor Default has a model
    Given no column and no New prompt model override is set at any scope
    When the project's "langy.chat" model is resolved
    Then it is refused as not configured

  @unit
  Scenario: An unset Langy cell borrows the Default model Langy can run
    Given a config sets only the Default column
    When the table resolves the config's Langy cell
    Then the cell holds the Default model, marked as inherited
    And a Default model Langy cannot run is stepped over, as the resolver steps over it

  @integration
  Scenario: An unset Langy cell shows the Default model faded
    Given a config sets only the Default column
    When I open the Default models table
    Then the config's Langy cell shows the Default model, faded as inherited

  @integration
  Scenario: A Langy cell with no Langy and no Default model reads Not configured
    Given a config sets neither the Langy nor the Default column
    When I open the Default models table
    Then the config's Langy cell reads "Not configured"

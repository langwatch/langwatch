Feature: Langy reads the Default model when its own column is unset
  As an organization admin
  I want the Default models table to show the model Langy really runs on
  So that an unset Langy column does not read "Not configured" while Langy works

  # The fallback map UNSET_ROLE_FALLBACK in the model-provider contract is the one source of truth:
  # the server resolver and the Default models table both read it, so they cannot disagree.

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
  Scenario: Langy refuses when neither Langy nor Default has a model
    Given no column is set at any scope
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

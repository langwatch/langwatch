Feature: Stored-error ops function
  Staff see how many stored results still hold a key-like string in an error text after the cleanup
  steps ran, and why each was kept. Outputs carry project ids, counts and weeks only. The counting
  is each owning module's (modules/evaluation/specs/evaluation-service.feature). ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organizations "ACME" and "Globex" exist

  @integration
  Scenario Outline: platform.stored_error_leftovers asks the module that owns the kind
    Given a redeemed "ops:read" session naming "platform.stored_error_leftovers"
    And ACME's project holds <kind> rows that still hold a key
    When the agent calls it for "<kind>"
    Then it answers that project's counts per reason and its oldest week, and no other kind's

    Examples:
      | kind       |
      | evaluation |
      | experiment |
      | scenario   |

  @integration
  Scenario: platform.stored_error_leftovers reads on from its cursor, within one kind
    Given more projects hold such rows than one answer lists
    When the agent calls it again with the cursor it was given
    Then the module is asked for the projects after the last one looked at
    And the cursor is refused for another kind

  @integration
  Scenario: platform.stored_error_leftovers counts one project when it is named
    When the agent calls it with a project id
    Then the module is asked about that project alone

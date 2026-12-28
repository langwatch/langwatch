@cli @docs
Feature: Copying CLI examples from the governance and coding agent guides
  @unit
  Scenario: The governance and usage guides use commands and flags the CLI accepts
    Given the command examples in the governance CLI, control plane and coding agent usage guides
    When the examples are checked against the CLI command tree
    Then every example names a registered command and uses supported options

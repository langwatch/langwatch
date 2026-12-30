Feature: Code typed into a form reads like code
  As someone writing a prompt template, a query or a small function in a form
  I want line numbers and syntax colours while I type
  So that I can read the code at a glance and still edit it as plain text

  @unit
  Scenario: Code splits into tokens that join back to the text
    Given a prompt, a query and a Python function
    Then each splits into coloured tokens
    And the tokens joined are exactly the text

  @integration
  Scenario: Template variables show as chips while the text stays plain
    Given the prompt "Grade {{output}} against {{expected}}"
    Then each variable is drawn as a chip
    And the field holds the prompt as plain text

  @integration
  Scenario: Line numbers follow logical lines
    Given a text of three lines ending with a newline
    Then the gutter numbers four lines
    And a long line that wraps keeps one number

  @integration
  Scenario: SQL keywords are highlighted
    Given the query "select input from trace where name = 'x'"
    Then "select", "from" and "where" are drawn as keywords whatever their case
    And the quoted text is drawn as a string

  @integration
  Scenario: Typing reports the new text
    Given an empty code field
    When I type "SELECT 1"
    Then the change handler receives the text typed so far

  @integration
  Scenario: A field label names and focuses the code box
    Given a code field inside a form field labelled "Prompt"
    When I click the label
    Then the code box has focus and is named "Prompt"

  @integration
  Scenario: An invalid field is marked
    Given a code field marked invalid
    Then the field is announced as invalid

  @integration
  Scenario: Selected text stays readable
    Given a code field with text in it
    When I select part of the text
    Then the selection is drawn see-through, so the selected text still shows under it

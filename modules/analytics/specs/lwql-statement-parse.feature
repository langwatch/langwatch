Feature: A LangWatchQL statement is parsed after each pause in typing
  As a screen that edits one statement in words and as a query
  I want the statement parsed a moment after the last keystroke
  So that the words follow the text without a request per key

  @integration
  Scenario: A new statement starts drawn and editable in words
    Given no saved statement
    Then the default statement is drawn, editable in words and checked as valid
    And nothing is fetched before the pause

  @integration
  Scenario: A saved statement waits for its first parse
    Given a saved statement
    Then the words show the undrawn parse and the check is in progress
    When describe accepts it
    Then the words show its parse and the statement is confirmed

  @integration
  Scenario: A statement the printer cannot print back is beyond words
    Given describe accepts a statement whose parse does not print it back
    Then the statement is beyond words and not editable in words

  @integration
  Scenario: A statement typed after one beyond words stays beyond words until it is parsed
    Given an accepted statement that is beyond words
    When I write a statement the printer can print back
    Then it stays beyond words while describe checks it
    And it is editable in words once describe accepts it

  @integration
  Scenario: A statement the printer starts to print back opens in words
    Given an accepted statement that is beyond words
    When the printer changes, so the same parse now prints it back
    Then the statement is editable in words without another parse

  @integration
  Scenario: A refused statement keeps the last parse that was accepted
    Given an accepted statement
    When I write a statement describe refuses
    Then the check is invalid with describe's issues
    And the words still show the accepted parse

  @integration
  Scenario: A describe that fails offers a retry
    Given a statement describe could not answer
    Then the check has failed
    When I retry
    Then describe is asked again

  @integration
  Scenario: An answer for an older statement is ignored
    Given describe answered for an earlier statement
    When I write a new statement before the pause ends
    Then the new statement is not confirmed by the old answer

  @integration
  Scenario: An edit in words prints the statement at once
    Given an accepted statement
    When I edit it in words
    Then the statement is the printed text and editable in words before describe answers

  @integration
  Scenario: An issue in a statement that starts with blank lines points at the shown text
    Given a statement that starts with a blank line and an indent
    When describe refuses it with an issue on its first line
    Then the issue points at the line and column the editor shows

  @integration
  Scenario: Typing back to a statement printed from words shows its words at once
    Given a statement printed by an edit in words
    When I type past it and back again before describe answers
    Then the words show what I had printed

  @integration
  Scenario: A statement replaced by its holder is parsed like a typed one
    Given a screen that holds the statement itself
    When it replaces the statement
    Then the words stay on the last accepted parse until describe accepts the new one

  @integration
  Scenario: Words printed by the holder show at once
    Given a screen that holds the statement itself
    When it replaces the statement with one printed from words
    Then those words are drawn before describe answers

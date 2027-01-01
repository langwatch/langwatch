Feature: One statement edited in words or as a query
  As someone writing which rows an evaluation or an automation acts on
  I want tabs that draw one LangWatchQL statement in words and as text
  So that I can edit it either way and always see where its check stands

  @integration
  Scenario: The first tab shows its pane and Query edits the text
    Given a statement editor with Simple and Query tabs
    Then the Simple pane shows
    When I open Query and type
    Then the change handler receives the new statement

  @integration
  Scenario: A refused statement names its issue on every tab
    Given a statement the check refused with an issue at line 3
    Then the words tab says the query cannot be saved and offers Open Query
    When I click Open Query
    Then the Query tab names the line and column of the issue

  @integration
  Scenario: Words left behind by a Query edit stay readable under a small notice
    Given a Query edit with an issue at line 3 left the words not editable
    Then the words still show, with one small line under them
    And it says the issue is on line 3
    And it offers Open Query

  @integration
  Scenario: A check that could not run offers Retry
    Given a statement whose check failed
    When I click Retry
    Then the retry handler runs

  @integration
  Scenario: The words wait only while the query is checked
    Given a statement still being checked
    Then the words tab says the query is being checked
    Given a statement that says more than the words can show
    Then the words show with nothing added

  @integration
  Scenario: A tab that needs the whole statement closes while the words hold less
    Given a statement that says more than the words can show and a tab that needs all of it
    Then that tab is disabled and Query is open
    When the statement changes to one the words can show
    Then the tab can be opened again and Query stays open

  @integration
  Scenario: An empty statement shows the hint under Query
    Given an empty statement and a hint
    When the Query tab is open
    Then the hint shows under the query

  @integration
  Scenario: A caller places the tab switch in its own frame
    Given a frame that puts the tab switch in a header
    Then the switch renders inside that header and the body below it

  @integration
  Scenario: A caller draws its own input for the statement
    Given a caller that draws its own input, such as an editor that completes from a schema
    When the Query tab is open
    Then the caller's input shows in place of the code box with the statement, the refusals and the change handler
    And the refusals still show under it

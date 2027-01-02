Feature: Another page borrows the Trace Explorer to pick traces from
  As somebody who needs a few traces of their choice on another page
  I want to find them with the Trace Explorer's own search and filters
  So that I do not learn a second way to look for a trace

  @integration
  Scenario: The picker is the Trace Explorer without what does not pick
    When a page opens the trace picker
    Then it shows the search, the filters, the time range and the table over the page
    And it shows no views, export, automation, grouping or bulk actions

  @integration
  Scenario: Nothing can be used before a trace is selected
    Given an open trace picker
    Then its button is off and says to select a trace first
    When the reader selects one
    Then the button is on and the foot says how many are selected

  @integration
  Scenario: Sample traces cannot be picked
    Given a project with no traces yet, whose Trace Explorer shows sample ones
    When a page opens the trace picker
    Then its button is off and says these are sample traces

  @integration
  Scenario: A press on a row selects it
    Given an open trace picker
    When the reader presses a row, or Enter on it
    Then the row is selected and no trace opens
    And a second press takes it out again

  @integration
  Scenario: Escape keeps the window and what was selected
    Given a trace selected
    When the reader presses Escape in the search
    Then the window stays open with the trace still selected

  @integration
  Scenario: Traces found with different searches are picked together
    Given a trace selected under one search
    When the reader searches for something else, selects another and uses them
    Then the page gets both, each with its time and its conversation

  @integration
  Scenario: More traces than the page can use are refused before they are handed over
    Given a page that can use 2 traces
    When the reader selects 3
    Then the button is off and says how many can be used

  @integration
  Scenario: The traces picked before open selected
    Given a page that already holds picked traces
    When it opens the trace picker again
    Then those traces are selected

  @integration
  Scenario: The Trace Explorer is left as the reader had it
    Given a search, a view and a selection in the Trace Explorer
    When a picker opens over another page, is used and closes
    Then the Trace Explorer has that search, view and selection again
    And its filters are open or closed as they were, whatever the picker did with its own
    And the picker itself opened on every trace, with no search

  @integration
  Scenario: The picker shows no content the Explorer hides from this reader
    Given a privacy rule that hides a trace's input and output from the reader
    When the trace is listed in the picker
    Then its input and output are not shown, as in the Trace Explorer
    And what the picker hands to the page holds no text of the trace

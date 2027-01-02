Feature: The trace explorer says what its table and drawer are doing

  @integration
  Scenario: A link into edit mode starts the correction on that trace
    Given a link to a trace drawer that asks for edit mode
    When the page opens on it
    Then a correction starts on that trace
    And the drawer is in edit mode

  @integration
  Scenario: A registered run resets the new-count baseline
    Given the trace table counting new traces
    When a run registers behind an eval chip
    Then the new-count baseline is reset
    And the next count is not compared against another context

  @integration
  Scenario: A lent trace row whose trace cannot be read says so and offers Retry
    Given a screen that lists a trace whose read fails
    Then the row names the trace instead of staying a placeholder
    And Retry reads the trace again

  @integration
  Scenario: A lent trace row reads as the trace table does
    Given a screen that lists a trace with a JSON input and an image
    Then the row shows the trace's age, name, duration and cost, then its Input and Output under their labels
    And the JSON reads as the table's preview reads it, and the image shows as a thumbnail
    And pressing the name opens the trace, or its conversation where the screen asks for that

  @integration
  Scenario: A lent trace row shows what the screen puts at its end once its text is there
    Given a screen that hands the row a verdict while the trace is still being read
    Then the row is a placeholder with no verdict
    And the verdict shows together with the trace's text

  @integration
  Scenario: A lent trace row shows what the screen matched instead of the input and output
    Given a screen that hands the row the part of the trace it matched
    Then the row shows that part under its label, and no Input or Output

  @unit
  Scenario: An empty table during a run says matches are still coming
    Given an Instant Eval that is still judging
    When the table has no rows yet
    Then it says there are no matches yet
    And it does not claim that nothing matches

  @unit
  Scenario: An empty table under an unjudged chip says these results are not judged
    Given an eval chip with no run for this window
    When the table has no rows
    Then it says these results are not judged
    And it does not claim that nothing matches

  @unit
  Scenario: An empty table under a failed run says the run failed
    Given an eval chip whose run failed
    When the table has no rows
    Then it says the Instant Eval did not finish, with the reason
    And it offers Retry
    And it neither claims that nothing matches nor that the run is still judging
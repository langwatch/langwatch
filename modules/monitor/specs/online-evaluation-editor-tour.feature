Feature: A short tour of the online evaluation editor
  As a member who writes their first online evaluation
  I want the parts of the page shown one after the other
  So that I see that picking traces, judging them, what happens next and testing are separate things

  @integration
  Scenario: The tour walks a new evaluation's four parts once
    Given a member who never closed the editor's tour
    When they open a new online evaluation
    Then the page is dimmed but What to evaluate
    And Next lights How to judge, When it runs and what happens, and Test it in turn
    When they press Done
    Then the tour closes and their account remembers it

  @integration
  Scenario: The tour is left at any step and stays away
    Given the tour is open
    When the member presses Skip
    Then the tour closes and their account remembers it
    And a member whose account remembers it sees no tour

  @integration
  Scenario: The tour stays away from saved evaluations and from Langy
    Given a member who never closed the editor's tour
    Then a saved evaluation opens without the tour
    And an evaluation that Langy proposed opens without it
    And the tour leaves the page once Langy reads or writes the draft, and is not remembered as closed

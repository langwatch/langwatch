Feature: Spotlight tour
  As a person who opens a page for the first time
  I want its parts lit one at a time with a few words each
  So that I see what each part is for before I use it

  @integration
  Scenario: A tour lights one part of the page at a time
    Given a page with three marked parts, one of which is not shown
    When its tour opens
    Then the first part is lit, the rest of the page is dimmed, and the words say "1 of 2"
    When Next is pressed
    Then the second part is lit
    And Back leads to the first again
    And the last step's button says Done and ends the tour

  @integration
  Scenario Outline: A tour can be left at any step
    Given an open tour
    When the person <leaves>
    Then the tour ends

    Examples:
      | leaves                   |
      | presses Skip             |
      | presses Escape           |
      | clicks beside the words  |

  @unit
  Scenario: A tour's words stand beside the lit part and inside the window
    Given a lit part at the left, at the right, across the top, across the bottom, or as large as the window
    When the place of the words is chosen
    Then they stand right, left, below, above, or in the part's lower corner
    And they are never cut by the window

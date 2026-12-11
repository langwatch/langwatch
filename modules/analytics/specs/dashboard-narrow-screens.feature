Feature: Dashboards stay readable on a phone or a narrow window

  As a member reading a dashboard on a phone or in a narrow window
  I want every widget to keep a readable width
  So that charts and tables are not squeezed into unreadable slivers

  Every board and curated grid shares one minimum card width (320px). When the grid is
  too narrow for two half-row cards at that width, the cards stack into one full-width
  column. Stacking is display-only: it never changes or saves a widget's placement.

  Rule: Narrow grids stack their cards

    @unit
    Scenario: A grid narrower than two minimum-width cards stacks
      Given the minimum card width of 320px and the 16px gap between cards
      When the grid is narrower than 656px
      Then its cards stack into one column
      And a grid 656px wide or wider keeps its layout

    @unit
    Scenario: Stacked cards follow reading order and keep their height
      Given cards placed side by side and on several rows
      When they stack
      Then they run top to bottom, then left to right, each full width and as tall as before

    @integration
    Scenario: A narrow grid shows one column and saves nothing
      Given a board with cards side by side
      When it renders in a phone-width container
      Then every card is full width, one under another
      And the cards cannot be moved or resized, so no placement is saved

    @integration
    Scenario: A wide grid renders exactly as before
      Given a board with cards side by side
      When it renders in a desktop-width container
      Then every card keeps its stored column, row, width and height

  Rule: Tables scroll sideways only in a stacked card

    @unit
    Scenario: A table in a stacked card keeps its columns
      Given a widget that draws a table
      When the grid stacks its cards
      Then each cell stays on one line and the card scrolls sideways instead of squeezing the columns

    @integration
    Scenario: The grid tells each card's frame whether it is stacked
      Given a board with cards side by side
      When it renders in a phone-width container
      Then each widget frame is told the grid is stacked
      And in a desktop-width container no frame is told so, and a narrow card's table wraps as before

    @unit
    Scenario: Stacking a card re-runs none of its queries
      Given a widget frame showing a chart whose queries have answered
      When the grid stacks or unstacks its cards and nothing else changes
      Then the frame's root follows the stacking
      And no query runs again and the widget's dashboard context is unchanged
      And a frame that mounts in a stacked grid starts stacked

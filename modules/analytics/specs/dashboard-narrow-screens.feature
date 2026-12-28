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

  Rule: A board's header follows the board's width, not the window's

    A docked Langy panel narrows the board while the window stays wide. When the title and the
    header's actions no longer fit side by side, the actions drop to their own line below it.

    @integration @browser @responsive
    Scenario: The board header stays usable when the board is narrow
      Given a dashboard board is about 250px wide beside a wide Langy panel
      Then the title does not wrap a letter at a time
      And the "Daily insights" toggle does not overlap the title
      And the "Add a widget" button is fully visible and reachable
      And this holds for a board the reader may edit, a read-only one and a From LangWatch one
      And it holds with and without the "Daily insights" toggle

    @integration @browser @responsive
    Scenario: The board header stays usable on a 390px wide screen
      Given a dashboard board in a window 390px wide, with no Langy panel open
      Then the title is readable and does not run into the "Daily insights" toggle
      And every action is fully visible

    @integration @browser @responsive
    Scenario: Editing a long description keeps the period control below the field
      Given a dashboard board in a window 390px wide, with the period control below a long description
      When the reader clicks the description to edit it
      Then the period control is still below the edit field
      And the field is as wide as the description was

    @integration @browser @responsive
    Scenario: Editing a short description leaves room to type and keeps the controls on their line
      Given a dashboard board 250px or 390px wide with a short description the reader may edit
      And the board may show a "Data from" control beside the period control
      When the reader clicks the description to edit it
      Then the edit field is at least 200px wide, or as wide as its line where that is narrower
      And the period and "Data from" controls stay on the line they were on

    @integration @browser @responsive
    Scenario: A long board name stays reachable when the header shortens it
      Given a board about 250px wide whose name is too long for two lines
      Then the title ends in an ellipsis after two lines
      And a reader who may rename the board sees the full name in the field the title opens
      And any other reader sees the full name on hover

    @integration @browser @responsive
    Scenario: A long organization or project name stays inside the scope badge
      Given a board about 250px wide whose scope badge names an organization and a project
      When either name is 60 characters long without spaces
      Then the name wraps inside the badge and the badge stays inside the header
      And short names leave the badge the size of its text on one line

    @integration @browser @responsive
    Scenario: A wide board keeps its header on one line
      Given a dashboard board at desktop width
      Then the title and the actions share one line, with the actions at the right edge

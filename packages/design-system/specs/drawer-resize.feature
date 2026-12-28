Feature: Resizable drawers
  As someone reading a long run transcript or editing an agent in a drawer
  I want to drag the drawer's edge wider or narrower
  So that the content fits the way I work, and the drawer opens that way next time

  A drawer opts in with `resizable` and a `widthKey`. The width stays between 360 pixels
  and about 90% of the window (or the width the drawer opened at, when that is wider), and
  is remembered under the key in the store the app
  installs: the signed-in reader's localStorage, forgotten at sign-out. Drawers that do
  not opt in keep the width their size gives them.

  @integration
  Scenario: A resizable drawer has a labelled edge the keyboard can reach
    Given a resizable drawer is open
    Then its left edge reads as a "Resize drawer" separator with its width, minimum and maximum
    And the edge can take keyboard focus

  @integration
  Scenario: Dragging the left edge resizes the drawer between its minimum and maximum
    Given a resizable drawer is open
    When the reader drags its left edge to the left
    Then the drawer widens
    And a drag past about 90% of the window stops there
    And a drag to the right stops at 360 pixels

  @integration
  Scenario: A drag remembers the width once, when the edge is let go
    Given a resizable drawer is open
    When the reader drags its left edge through several widths
    Then the drawer follows every move
    And the width is written to the store once, when the edge is let go

  @integration
  Scenario: Widening a drawer that opens past 90% of the window never narrows it
    Given a window where a drawer opens wider than 90% of it
    When the reader presses the left arrow on its edge
    Then the drawer keeps the width it opened at
    And it opens at that width next time

  @integration
  Scenario: The drawer content takes the resized width
    Given the reader resized a drawer, including one built from parts with its own maximum width
    Then the drawer content is drawn at the resized width from md up

  @integration
  Scenario: Arrow keys on the edge resize the drawer
    Given the drawer's edge has keyboard focus
    When the reader presses the left arrow
    Then the drawer widens by one step
    When the reader presses the right arrow
    Then the drawer narrows by one step

  @integration
  Scenario: The width is remembered per key and restored when the drawer opens
    Given the reader resized a drawer remembered under a key
    When a drawer with the same key opens
    Then it opens at the remembered width
    And a drawer with another key opens at its default width

  @integration
  Scenario: Double-clicking the edge returns the drawer to its default width
    Given the reader resized a drawer
    When the reader double-clicks its edge
    Then the drawer returns to its default width
    And the remembered width is forgotten

  @integration
  Scenario: A drawer that does not opt in keeps its fixed width
    Given a drawer without resizable
    Then it shows no resize edge

  @integration
  Scenario: A browser that refuses to remember still resizes the drawer
    Given the browser's storage throws on every read and write
    When the reader widens a resizable drawer from its edge
    Then the drawer widens for this tab

  @integration
  Scenario: A new reader opens drawers at their own widths, not the last reader's
    Given one reader resized a drawer in this tab
    When another reader signs in in the same tab
    Then the drawer reads the width the new reader remembered, or its default

  @integration
  Scenario: Content reads the width its drawer is drawn at
    Given a resizable drawer that keeps its default width, with a side panel docked beside it
    Then its content reads the default width, less what the panel takes
    And once the reader resizes it, the width they chose

  @integration
  Scenario: A drawer built from parts opts in on its content
    Given a drawer whose content part is resizable
    When the reader drags its left edge to the left
    Then the drawer widens and the width is remembered under its key

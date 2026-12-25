Feature: Resizable run drawers
  As someone reading a scenario run's transcript
  I want to drag the run drawer wider or narrower
  So that long messages and tool calls fit, and the next run opens at the same width

  Each run drawer remembers its own width. Resizing works as the design system's
  resizable drawer does (packages/design-system/specs/drawer-resize.feature).

  @integration
  Scenario: The run detail drawer can be resized and remembers its width
    Given a run is open in the run detail drawer
    When the reader widens it from its left edge
    Then the drawer widens
    And the width is remembered for the next run detail drawer

  @integration
  Scenario: The run drawer opened from Agent testing can be resized and remembers its width
    Given a run is open in the Agent testing run drawer
    When the reader widens it from its left edge
    Then the drawer widens
    And the width is remembered for the next Agent testing run drawer

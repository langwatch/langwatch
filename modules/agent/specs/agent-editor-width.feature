@agent
Feature: Resizable agent editor drawers
  As someone writing an agent's code, connector blocks or HTTP mapping
  I want to drag the editor drawer wider or narrower
  So that the code fits, and every agent editor opens at the width I chose

  The code, HTTP, workflow, voice and Scenario Connector editors share one remembered
  width. Resizing works as the design system's resizable drawer does
  (packages/design-system/specs/drawer-resize.feature).

  @integration
  Scenario: An agent editor drawer can be resized and remembers the shared width
    Given the Scenario Connector editor is open
    When the reader widens it from its left edge
    Then the drawer widens
    And the width is remembered for every agent editor drawer

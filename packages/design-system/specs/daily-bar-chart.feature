Feature: Daily bar chart
  As someone building a screen that counts something per day
  I want one bar per day drawn against the busiest day
  So that a month reads at a glance and every daily count looks the same

  @integration
  Scenario: Each day is drawn against the busiest day
    Given three days counting 100, 1 and 0
    When the chart is drawn
    Then the busiest day fills the chart
    And the small day keeps a visible sliver
    And the empty day draws no bar

  @integration
  Scenario: Hovering a bar names its day and the axis labels the month
    Given a chart of a month of days with axis labels
    When it is drawn
    Then hovering a bar shows its day and its count
    And each axis label sits under the day it names
    And a screen reader hears the summary in place of the bars

  @integration
  Scenario: A rate fills the chart at its own top, each bar in its own colour
    Given bars for 100%, 80% and 0% drawn against a top of 1
    And the 80% bar coloured orange and the others green
    When the chart is drawn
    Then the 100% bar fills the chart and the 80% bar fills four fifths of it
    And each bar carries its own colour

  @integration
  Scenario: A rate of 0 draws a sliver, a day without a rate draws nothing
    Given bars for a rate of 0% and for a day with no rate, drawn against a top of 1
    When the chart is drawn
    Then the 0% bar keeps a visible sliver in its own colour
    And the day with no rate draws no bar

  @integration
  Scenario: A marked bar shows its mark and a clickable bar opens what it counts
    Given a chart whose second bar is marked "v8" and whose bars open on click
    When the viewer clicks the second bar
    Then the click names the second bar
    And the mark "v8" sits at that bar's left edge
    And each bar is a button named by its title

Feature: Trigger conditions fire on what they state, and a condition that can never fire is refused

  An automation on evaluation results states its condition as structured filters. The match
  preview reads a score condition as a range, both bounds included, and the matcher that
  decides whether the automation fires must read it the same way. A condition no result can
  hold, such as an evaluation state that evaluations never report or a score range whose bounds
  are not two numbers with the lower first, would save fine and never fire, so a save refuses
  it and a stored one is flagged wherever the automation is shown.

  A fire is recorded once per automation and trace id. Traces fire only within a day of their
  start, so a fire recorded more than a week ago belongs to an earlier trace that reused the id
  after retention, and it no longer holds a new trace back.

  @unit
  Scenario: A score range condition fires for a score between its bounds
    Given an automation whose evaluation score condition is the range 0.2 to 0.8
    When a result of that monitor scores 0.5
    Then the condition matches
    And a score of exactly 0.8 matches too
    And a score of 0.9 does not

  @unit
  Scenario: A score range reads its bounds as the match preview does
    Given a score condition whose bounds are written as text the preview parses as numbers
    When a result inside the parsed bounds is matched
    Then the condition matches as the preview counted it

  @unit
  Scenario: A score range whose bounds cannot hold matches nothing
    Given a score condition with its lower bound above its upper bound, or a bound that is not a number
    When a result of that monitor is matched
    Then the condition does not match

  @unit
  Scenario: Saving an evaluation state that evaluations never report is refused
    Given an automation whose evaluation state condition names "Error_Message"
    When it is saved
    Then the save is refused with trigger_filter_value_unmatchable naming the field
    And a condition naming "error" saves

  @unit
  Scenario: Saving a score condition that is not a range is refused
    Given an automation whose evaluation score condition has its bounds reversed
    When it is saved
    Then the save is refused with trigger_filter_value_unmatchable

  @unit
  Scenario: The evaluation states a condition may name are the ones evaluations report
    Then the states the save accepts are exactly the states an evaluation run carries

  @unit
  Scenario: A stored condition that can never match is flagged in the list and the view
    Given a stored automation whose evaluation state condition names "Error_Message"
    When its conditions are shown
    Then the condition is marked as never matching, naming the value

  @integration
  Scenario: A fire recorded for an earlier trace with the same id does not hold back a new one
    Given an automation that fired for trace id X more than a week ago
    When a new trace with id X matches it
    Then the new match claims the fire and is sent
    And a trace matched again within the week is still sent only once

  @unit @integration
  Scenario: A reused trace id adds dataset rows of its own beside the earlier fire's rows
    Given an add-to-dataset automation that fired for trace id X more than a week ago
    When a new trace with id X matches it
    Then its rows get ids apart from the rows the earlier fire added
    And every retry of the new fire writes those same ids
    And the rows of the earlier fire stay as they were

Feature: Conversation rows count only the evaluations that reached a verdict
  The conversation lens shows "passed out of judged" for a conversation and for
  each of its turns. Skipped, errored, still-running and score-only evaluations
  have no verdict, so they are not part of that total and never turn the dot
  green on their own.

  @unit
  Scenario: Skipped and errored evaluations are left out of a conversation's verdict total
    Given a conversation whose turns hold one passed, one skipped, one errored and one score-only evaluation
    When the conversation row is built
    Then it counts 1 passed out of 1 judged

  @unit
  Scenario: A conversation with no verdicts shows no verdict total
    Given a conversation whose turns hold only skipped evaluations
    When the conversation row is built
    Then it counts no judged evaluations, so no green "0/2" is shown

  @integration
  Scenario: A turn with only skipped evaluations shows no verdict chip
    Given a turn whose evaluations were all skipped
    When the turn is drawn in the compact conversation view
    Then no verdict chip is shown

  @integration
  Scenario: A turn's verdict chip counts passed out of judged
    Given a turn holding one passed, one failed and one skipped evaluation
    When the turn is drawn in the compact conversation view
    Then its verdict chip reads "1/2"

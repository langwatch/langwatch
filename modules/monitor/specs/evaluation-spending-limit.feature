Feature: A run stopped by a used-up spending limit says so, and leads to where it is lifted
  As somebody testing or reading an evaluation
  I want a run that stopped for a limit to say which one and take me to it
  So that I do not look for a mistake in my evaluation that is not there

  # Shown wherever a verdict is: Test it on traces, datasets and typed rows, and a result's page.

  @unit
  Scenario Outline: A used-up limit has its own words in place of an error
    Given a run that stopped with the cause <cause>
    Then its verdict reads "<label>" in amber, and is counted under that name, not as an error

    Examples:
      | cause                                 | label          |
      | evaluator_free_evals_used_up          | no credits     |
      | evaluator_instant_evals_limit_reached | no credits     |
      | evaluator_credits_used_up             | no credits     |
      | evaluator_out_of_credit               | no credits     |
      | evaluator_gateway_budget_reached      | budget reached |

  @unit
  Scenario: Each limit leads to the page that lifts it
    Given a member who may change billing, budgets and model providers
    Then used-up free Instant Evals lead to upgrading the plan
    And a used-up Instant Evals budget of a paying organization leads to Plan & billing, with no word of an upgrade
    And credits for LangWatch models lead to buying credits
    And an AI Gateway budget leads to the budgets, and a provider out of credit to Model providers

  @unit
  Scenario: A member who may not lift a limit is told whom to ask
    Given a member who may not change billing, budgets or model providers
    Then each limit says to ask an admin and offers no page

  @unit
  Scenario: A judge that failed for another reason is still an error
    Given a run whose judge timed out
    Then its verdict reads "error" and no limit is named

  @unit
  Scenario: An error of the member's own code never reads as a used-up limit
    Given a code evaluator that raised "Payment required for order 402"
    Then the server names the cause as the evaluator's own error
    And its verdict reads "error" in Test it and on the results page, with the text it raised

  @integration
  Scenario: The opened result keeps the error's own words under the limit
    Given a run stored before runs had a cause, whose text names a used-up limit
    When the member opens its result
    Then it says what ran out, and under it the text of the error

  @integration
  Scenario: A press on the verdict opens the page that lifts the limit
    Given Test it judged a trace and the organization's free Instant Evals were used up
    When the member hovers its "no credits" verdict
    Then it says in one line what ran out
    And a press opens Plan & billing in a new tab, so the unsaved evaluation stays

  @integration
  Scenario: The results page names a used-up limit too
    Given a saved evaluation whose latest run stopped for a used-up budget
    When the member opens its page
    Then the run reads "budget reached" in amber, and hovering it says what ran out

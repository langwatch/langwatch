Feature: Each experiment result row shows what it cost, evaluations included
  As someone comparing experiment results
  I want each row's cost to include what its evaluators cost
  So that a row judged by a paid evaluator never shows a missing or partial cost

  # The run totals already add evaluator cost to target cost; the row readout
  # showed only the target's. A row whose target reported no cost (an SDK
  # experiment that logs only evaluators) showed nothing at all.

  @unit @regression
  Scenario: A row's cost adds its evaluators' cost to its target's
    Given a row whose target cost 0.002 USD and whose two evaluators cost 0.001 USD each
    When its cost is read
    Then it reads 0.004 USD, split into 0.002 USD for the target and 0.002 USD for evaluations

  @unit @regression
  Scenario: A row whose target reported no cost shows its evaluators' cost
    Given a row whose target reported no cost and whose evaluator cost 0.01 USD
    When its cost is read
    Then it reads 0.01 USD

  @unit
  Scenario: A row with no cost reported anywhere has an unknown cost, not zero
    Given a row whose target and evaluators reported no cost
    When its cost is read
    Then it has no cost to show

  @integration @regression
  Scenario: The row's cost badge shows the total and names the split
    Given a result row whose target and evaluator each reported a cost
    When the row is shown
    Then its cost badge shows the total
    And its tooltip names the target and evaluation costs

  @unit @regression
  Scenario: A row's cost sort counts its evaluations, as its badge does
    Given one row whose target cost 0.002 and whose evaluations cost 0.020
    And another whose target cost 0.010 and whose evaluations cost 0.001
    And a row with no reported cost
    When the results are sorted by cost, ascending
    Then the 0.011 row comes before the 0.022 row
    And the row with no reported cost comes last

  @unit @regression
  Scenario: The column's total cost adds up the row costs it shows
    Given one row whose target cost 0.002 and whose evaluation cost 0.003
    And another whose target reported no cost and whose evaluation cost 0.001
    When the target column's totals are computed
    Then its total cost is 0.006, the sum of the two row badges

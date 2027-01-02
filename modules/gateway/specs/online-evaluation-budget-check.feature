Feature: An online evaluation asks the gateway's budgets before a judge call
  The gateway answers from its spend ledger, in process, as it does for a virtual key's request:
  the evaluation's own UTC day and every blocking project, team and organization budget it falls
  under. Nothing is reserved. Calls already running when a limit is reached still finish and are
  charged, and so are the ones that start before the ledger shows the last calls (ADR-275).

  @integration
  Scenario: A judge call is charged to the evaluation's day and to every budget it falls under
    Given an online evaluation's judge call of 0.40 USD
    When its usage is recorded twice under one request id
    Then the evaluation's day and the organization budget each rise by 0.40 USD once
    And the call's spend row carries the label "online_evaluation" and names the evaluation

  @integration
  Scenario: A spent day stops the evaluation until the next UTC day
    Given a daily cap of 1.00 USD and 1.00 USD spent today
    When the evaluation asks
    Then it is stopped by its daily cap until 00:00 UTC

  @unit
  Scenario Outline: A spent blocking budget stops the evaluation
    Given the project's <scope> has a blocking budget with nothing left
    When the evaluation asks
    Then it is stopped by that budget, named with when it resets

    Examples:
      | scope        |
      | project      |
      | team         |
      | organization |

  @unit
  Scenario: The budget that lasts longest is the one named
    Given the evaluation's day and a monthly budget are both spent
    When the evaluation asks
    Then it is stopped by the monthly budget

  @unit
  Scenario: A budget that only warns never stops an evaluation
    Given the organization's budget only warns and is spent
    When the evaluation asks
    Then it may run

  @unit
  Scenario: A budget limited to one provider stops only evaluations judged on that provider
    Given a spent blocking budget limited to one model provider
    When an evaluation judged on that provider asks
    Then it is stopped by that budget
    But an evaluation judged on another provider, or whose judge names no model, may run

  @unit
  Scenario: The ledger is read again after ten seconds, and after one second from half a limit on
    Given an evaluation with 0.40 USD of its 1.00 USD day spent
    When it asks many times
    Then the ledger is read once every ten seconds
    But from 0.50 USD on it is read once every second

  @unit
  Scenario: A check can ask for a reading taken now
    Given a kept reading that has room and a day spent since
    When the evaluation asks for a fresh reading
    Then the ledger is read and it is stopped
    But when the ledger cannot be read the answer is unreadable, not the last reading

  @unit
  Scenario: A stop says when a limit could not be read
    Given a spent day and budgets that cannot be read
    When the evaluation asks for a fresh reading
    Then it is stopped by its daily cap, and the answer says that a limit was not read

  @unit
  Scenario: A check for a reading taken now does not take one already on its way
    Given a read of the ledger that has not answered yet and a day spent since it began
    When two checks ask for a fresh reading
    Then the ledger is read once more for both and they are stopped

  @unit
  Scenario: Many evaluations in one project share one reading of the project's budgets
    Given ten evaluations in one project
    When they all ask in the same second
    Then the project's budgets are read once

  @unit
  Scenario: The last reading decides when the ledger cannot be read
    Given the last reading said the day was spent
    When the ledger cannot be read
    Then the evaluation is still stopped

  @unit
  Scenario: A ledger that cannot be read is not asked before every call
    Given the last reading said there was room below half the limit
    When the ledger cannot be read and the evaluation asks many times in ten seconds
    Then the ledger is asked once

  @unit
  Scenario: A provider that cannot be looked up leaves the last reading deciding
    Given a spent blocking budget limited to one model provider stopped an evaluation
    When the evaluation's provider cannot be looked up
    Then the evaluation is still stopped

  @unit
  Scenario: The provider a budget is checked for is the one the judge call runs on
    Given two provider rows serve the judge's model
    When the evaluation asks
    Then the budget of the row the judge call would pick is asked

  @unit
  Scenario: An evaluation runs when the ledger was never readable
    Given the ledger could never be read
    When the evaluation asks
    Then it may run and the failure is logged

  @unit
  Scenario: A raised limit starts the evaluation again by itself
    Given an evaluation stopped by a budget
    When the budget is raised and the reading is read again
    Then the evaluation may run

  @unit
  Scenario: A backfill's calls are charged to the budgets but not to the evaluation's day
    Given a judge call an evaluation's backfill made
    When it is charged
    Then the project, team and organization budgets rise
    But the evaluation's day does not

  @unit
  Scenario: A virtual key's request cannot charge an evaluation's day
    Given a request made with a virtual key whose metadata names an online evaluation
    When it is charged
    Then no evaluation's day rises

  @unit
  Scenario: A PII evaluator's calls are charged, and redacting a trace still charges no budget
    Given an online evaluation that checks for personal data with the PII model
    When its call is charged
    Then the evaluation's day and the budgets rise
    But a call that only redacts a stored trace charges no budget

  @unit
  Scenario: An online evaluation's spend row reads as that evaluation
    Given a spend row a judge call of the online evaluation "Tone of voice" wrote
    When a member reads the billing events
    Then its key reads "Tone of voice (online evaluation)"

  @integration
  Scenario: Usage can be narrowed to online evaluations
    When a member picks "Online evaluations" on the billing events page
    Then only the rows online evaluations wrote are asked for

Feature: An evaluation's provider usage reaches the spend ledger even when the ledger fails
  An evaluator or a topic clustering call that langevals runs on stored provider
  credentials writes the usage langevals reports to the gateway spend ledger
  (ADR-193). The provider has already answered and billed the call, so the
  evaluation never fails on a ledger error. A write that throws is handed to the
  worker, which retries it until it lands or ends dead in the outbox where an
  operator sees it. A refusal no retry can change (no spend pipeline, no team to
  bill) is logged with every figure and not retried. A hand-off that fails too,
  or misses its 5 second bound, is logged with every figure; a late send can
  still land. The request id names the request type, the evaluation's
  idempotency key and the model, so a retry is one ledger row.

  @unit @regression
  Scenario: A langevals usage write that fails once is retried and recorded exactly once
    Given an evaluation whose first ledger write of its langevals usage fails
    When langevals answers with a verdict
    Then the verdict reaches the caller unchanged
    And the usage is handed to the worker under its request id
    And the worker's retry writes it to the ledger
    And a second delivery of the hand-off writes nothing more

  @unit @integration @regression
  Scenario: A langevals usage write that keeps failing ends dead in the outbox, not dropped
    Given an evaluation whose every ledger write of its langevals usage fails
    When the worker's retries run out
    Then the outbox message for its request id is dead, with every figure it carried
    And it is written once an operator redrives it after the ledger is back

  @unit
  Scenario: Langevals usage the ledger refuses for good is logged once, not retried
    Given a deployment with no spend pipeline, or a project with no team to bill
    When an evaluation's langevals usage is written, by the call or by a handed-off retry
    Then nothing more is handed to the worker and no retry is scheduled
    And the usage is logged as not written to the ledger, with every figure it carried

  @unit
  Scenario: Langevals usage the hand-off cannot take either is logged with every figure
    Given a ledger write that fails and a hand-off that fails too or does not answer within 5 seconds
    When langevals answers with a verdict
    Then the verdict reaches the caller unchanged, after waiting on the hand-off at most 5 seconds
    And the usage is logged as not written to the ledger, with every figure it carried

  @unit @regression
  Scenario: An evaluation with two models waits on one hand-off bound, not one per model
    Given an evaluation whose langevals answer reports usage for two models
    And a ledger write that fails for both and a hand-off that does not answer
    When langevals answers with a verdict
    Then both usages are handed to the worker side by side
    And the verdict reaches the caller after one hand-off bound, not two

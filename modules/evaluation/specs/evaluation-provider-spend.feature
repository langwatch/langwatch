Feature: Evaluation usage an earlier release handed over still reaches the spend ledger
  Earlier releases sent evaluations to a separate service, and handed the provider usage of a call
  to the worker when the spend ledger did not take it at once (ADR-193). No release after them
  hands anything over. The worker still writes what is waiting: it retries a failing write until it
  lands or ends dead in the outbox, where an operator sees it. A refusal no retry can change (no
  spend pipeline, no team to bill) is logged with every figure. The request id names the request
  type, the evaluation's idempotency key and the model, so a retry is one ledger row.

  @unit @regression
  Scenario: Handed-off usage whose write fails once is retried and recorded exactly once
    Given usage an earlier release handed over, twice under one request id
    When its first write to the ledger fails
    Then the worker's retry writes it to the ledger
    And nothing more is written for that request id

  @unit @integration @regression
  Scenario: Handed-off usage whose write keeps failing ends dead in the outbox, not dropped
    Given handed-off usage whose every write to the ledger fails
    When the worker's retries run out
    Then the outbox message for its request id is dead, with every figure it carried
    And it is written once an operator redrives it after the ledger is back

  @unit
  Scenario: Handed-off usage the ledger refuses for good is logged once, not retried
    Given a deployment with no spend pipeline, or a project with no team to bill
    When the worker writes handed-off usage
    Then no retry is scheduled
    And the usage is logged as not written to the ledger, with every figure it carried

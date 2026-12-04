Feature: A studio workflow's provider usage reaches the spend ledger even when the ledger fails
  A workflow run writes each LLM node's token usage to the gateway spend ledger
  (ADR-193). The provider has already answered and billed the call, so the run
  never fails on a ledger error. A write that fails is handed to the worker,
  which retries it until it lands or ends dead in the outbox where an operator
  sees it; it is never logged and dropped. The request id names the trace,
  workflow, node and model, so a retry or a re-entry is one ledger row.

  @unit
  Scenario: A ledger write that fails once is retried and recorded exactly once
    Given a workflow node's usage whose first ledger write fails
    When the run answers
    Then the run's answer reaches the caller unchanged
    And the usage is handed to the worker under its request id
    And the worker's retry writes it to the ledger
    And a second delivery of the hand-off writes nothing more

  @unit
  Scenario: A ledger write that keeps failing ends dead in the outbox, not dropped
    Given a workflow node's usage whose every ledger write fails
    When the worker's retries run out: 21 attempts, 5 seconds doubling to a 30 minute cap,
      spanning 6 hours 12 minutes 35 seconds from the first retry to the last
    Then the outbox message for its request id is dead, with every figure it carried
    And it is visible to an operator to redrive

  @unit
  Scenario: A deployment with no spend ledger hands nothing to the worker
    Given a deployment whose gateway has no spend pipeline
    When a workflow node's usage is written
    Then nothing is handed to the worker

  @unit
  Scenario: Usage for a project with no team to bill is logged once, not retried
    Given a project the gateway cannot attribute to a team, which no retry can change
    When a workflow node's usage for it is written, by the run or by a handed-off retry
    Then nothing more is handed to the worker and no retry is scheduled
    And the usage is logged once as not written to the ledger, with every figure it carried

  @unit
  Scenario: Usage the hand-off cannot take either is logged with every figure
    Given a ledger write that fails and a hand-off that fails too
    When the run answers
    Then the run's answer reaches the caller unchanged
    And the usage is logged as not written to the ledger, with every figure it carried

  @unit
  Scenario: An operator re-enters dropped usage from its log line by request id
    Given the log line of a workflow node's usage that was not written to the ledger
    When an operator runs the re-entry task with that line
    Then the usage is handed to the worker under the request id the line names
    And a line that is not a workflow usage entry is refused by name

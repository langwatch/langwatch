Feature: A platform call's provider usage reaches the spend ledger even when the ledger fails
  A LangWatch feature calling a model on stored provider credentials (a Langy
  conversation title, a prompt default, the playground) writes the call's token
  usage to the gateway spend ledger (ADR-193). The provider has already answered
  and billed the call, so the call never fails on a ledger error. A write that
  throws is handed to the worker, which retries it until it lands or ends dead in
  the outbox where an operator sees it. A refusal no retry can change (no spend
  pipeline, no team to bill) is logged with every figure and not retried. A
  hand-off that fails too is logged with every figure, a line an operator may
  need to act on; one that only misses its 5 second bound is logged the same way,
  but its late send can still land. The request id names the feature and the
  provider's response id (a generated id when the provider gives none), so a
  retry is one ledger row.

  @unit
  Scenario: A platform call's ledger write that fails once is retried and recorded exactly once
    Given a platform call whose first ledger write fails
    When the provider answers, generated or streamed
    Then the call's answer reaches the caller unchanged
    And the usage is handed to the worker under its request id
    And the worker's retry writes it to the ledger
    And a second delivery of the hand-off writes nothing more

  @unit @integration
  Scenario: A platform call's ledger write that keeps failing ends dead in the outbox, not dropped
    Given a platform call whose every ledger write fails
    When the worker's retries run out: 21 attempts, 5 seconds doubling to a 30 minute cap
    And those retries span 6 hours 12 minutes 35 seconds from the first to the last
    Then the outbox message for its request id is dead, with every figure it carried
    And it is written once an operator redrives it after the ledger is back

  @unit
  Scenario: A deployment with no spend ledger hands no platform call usage to the worker
    Given a deployment whose gateway has no spend pipeline
    When a platform call's usage is written
    Then nothing is handed to the worker

  @unit
  Scenario: Platform call usage for a project with no team to bill is logged once, not retried
    Given a project the gateway cannot attribute to a team, which no retry can change
    When a platform call's usage for it is written, by the call or by a handed-off retry
    Then nothing more is handed to the worker and no retry is scheduled
    And the usage is logged once as not written to the ledger, with every figure it carried

  @unit
  Scenario: Platform call usage the hand-off cannot take either is logged with every figure
    Given a ledger write that fails and a hand-off that fails too or does not answer within 5 seconds
    When the provider answers
    Then the call's answer reaches the caller unchanged, after waiting on the hand-off at most 5 seconds
    And the usage is logged as not written to the ledger, with every figure it carried

  @unit @regression
  Scenario: A platform call priced by the project's own cost rule carries that price to the ledger
    Given a platform call on the project's own provider account with the project's cost rules
    When the provider answers a chat or an embeddings call for a model a project rule matches
    Then the usage carries the rule's price with the rate version project-cost-rule
    When no project rule matches the model
    Then the usage carries no price and the gateway rates it from the catalogue

  @unit @regression
  Scenario: A project cost rule that would price a call below zero leaves it at the list price
    Given a project cost rule with a negative price for a model
    When a call's quantities at that rule add up to less than 0 USD
    Then the usage carries no project price and the gateway rates it from the catalogue
    And the run is priced at the catalogue price too, so spend never goes down

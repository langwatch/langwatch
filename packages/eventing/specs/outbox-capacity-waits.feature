Feature: An outbox message refused for want of capacity waits instead of dying

  A process-manager outbox message is delivered at least once and retired as
  dead after its delivery attempts run out. Some refusals say nothing about the
  message: ClickHouse had no statement slot for it ("Too many queries in
  flight") or ran out of memory, the receiver rate-limited it (HTTP 429), or a
  store the delivery must check first did not answer.
  Those clear as the load drains, so they spend no delivery attempt, and the
  messages one burst refused come back spread out rather than together.

  Background:
    Given a pending outbox message

  @unit
  Scenario: A message refused by ClickHouse for want of a statement slot is never dead-lettered
    Given the handler is refused with "clickhouse_overloaded" more times than the message's delivery attempts
    When ClickHouse frees a slot and the message is offered again
    Then the message is delivered
    And it was never retired as dead
    And no attempt entry was recorded for the refusals

  @unit
  Scenario: A rate-limited delivery is never dead-lettered
    Given the receiver answers HTTP 429 more times than the message's delivery attempts
    When the receiver accepts the next delivery
    Then the message is delivered
    And it was never retired as dead

  @unit
  Scenario: The messages one refusal burst refused come back at different times
    Given two messages refused for want of a statement slot in the same batch
    When their next delivery times are scheduled
    Then each waits at least two seconds
    And they are offered again at different times

  @unit
  Scenario: A capacity wait grows with how long the message has waited
    Given a message first refused just now and another one waiting for ten minutes
    When both are refused for want of a statement slot
    Then the older message waits longer, at least one minute and at most two

  @unit
  Scenario: A ClickHouse out of memory waits at least thirty seconds
    Given the handler is refused because the ClickHouse server is out of memory
    Then the message is offered again no sooner than thirty seconds later

  @unit
  Scenario: A capacity wait starts when the refusal happened
    Given a handler refused for want of a statement slot five seconds into the drain
    Then the message is offered again no sooner than two seconds after the refusal

  @unit
  Scenario: A rate limit a wrapper keeps as its cause waits like any rate limit
    Given the handler fails with a retryable error whose cause is an HTTP 429 refusal
    Then the message waits without spending its attempt
    But a wrapper that refused a retry still retires the message

  @unit
  Scenario: A delivery that could not read what it must check first is never dead-lettered
    Given the handler cannot read the project's privacy policy more times than the message's delivery attempts
    When the policy can be read again
    Then the message is delivered
    And each wait was at least thirty seconds and spent no attempt

  @unit
  Scenario: A failure that is not about capacity still spends its attempts
    Given the handler fails with an error that names no capacity refusal
    When its delivery attempts run out
    Then the message is retired as dead

  @unit
  Scenario: A capacity wait never reads as outbox lag
    Given a message ClickHouse refused for want of a statement slot
    When it is leased again fifty milliseconds after its wait ends
    Then the dispatch lag it records is fifty milliseconds, not the time since its commit

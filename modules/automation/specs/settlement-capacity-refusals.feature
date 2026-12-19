Feature: A settlement refused for want of capacity waits instead of dead-lettering

  A trace automation's notification or persist page is a process-manager
  outbox message. When ClickHouse has no statement slot for it ("Too many
  queries in flight") or Slack rate-limits the send, nothing is wrong with the
  automation or the match: the outbox waits the refusal out without spending a
  delivery attempt (packages/eventing/specs/outbox-capacity-waits.feature), so
  the alert arrives late rather than never. Those refusals are not reported as
  errors.

  @unit
  Scenario: Slack's rate limit is marked as a wait on Slack's capacity
    Given a Slack automation whose send Slack refuses with HTTP 429, with the code "rate_limited", or as an incoming webhook answering 429
    When the automation fires
    Then the refusal is retryable and marked as rate limited
    And a Slack 5xx is retryable but not marked as rate limited

  @unit
  Scenario: A settlement refused for want of a ClickHouse statement slot is waited out unreported
    Given a settlement whose read is refused with "clickhouse_overloaded"
    When the match settles
    Then the refusal goes back to the outbox to wait
    And no error is reported for it

  @unit
  Scenario: A rate-limited notification is waited out unreported
    Given a notification whose Slack send is rate limited
    When the digest settles
    Then the refusal goes back to the outbox to wait
    And no error is reported for it

  @unit
  Scenario: A persist page with an ordinary failure beside a capacity refusal spends its attempt
    Given a persist page where one trace is refused for want of a statement slot
    And another trace fails with an ordinary retryable error
    When the page settles
    Then the page rethrows the ordinary failure, so the outbox spends an attempt on it

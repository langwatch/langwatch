Feature: Map Projections

  Map projections are stateless transformations that turn individual events into
  stored records. They are used for simple storage of denormalized event data.

  Background:
    Given a registered map projection "spanStorage" for aggregate type "trace"

  @unit
  Scenario: Event transformation
    When a "span_received" event arrives
    Then the "map(event)" function is called
    And the resulting record is appended to the store

  @unit
  Scenario: Skipping events
    When an event arrives that the map projection is not interested in
    And the "map(event)" function returns null
    Then no record is appended to the store

  @unit
  Scenario: Parallel processing
    Given multiple events arrive for various aggregates
    When they are dispatched to the simple projection queue
    Then events are processed independently and potentially in parallel
    And no cross-event ordering is guaranteed or required

  @unit
  Scenario: A batch checks its redeliveries with one read of the log's keys
    Given a map projection that skips events whose idempotency key an earlier event holds
    When a batch of events of several aggregates is mapped
    Then the log is asked once who first held each key, and no event payload is read
    And an event whose key an earlier event holds is skipped
    And an event whose key only a later copy holds is still mapped

  @unit @integration
  Scenario: The log answers the first event it accepted under each key
    Given a log holding two events under one key, and other keys and tenants
    When the first holders of some keys are asked for
    Then each key answers its earliest event of that tenant and aggregate
    And a key the log does not hold is left out

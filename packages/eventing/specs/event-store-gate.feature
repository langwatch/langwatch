Feature: A pipeline's event store gate

  A pipeline may put a gate in front of its event store. The gate sees every event a command
  produced and decides which of them are stored.

  @unit
  Scenario: A pipeline's gate decides which events are stored
    Given a pipeline with a gate in front of its event store
    When a command produces events and the gate admits some of them
    Then only the admitted events are stored and dispatched

  @unit
  Scenario: A gate that fails keeps the command for a retry
    Given a pipeline whose gate cannot answer
    When a command produces an event
    Then the command fails and nothing is stored

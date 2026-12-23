Feature: Background outbox work gives way when the database is busy

  The worker's process-manager outboxes share one Postgres with the requests people are waiting
  on. Each worker process times a trivial probe query and bounds how many outbox intents it runs
  at once: the bound halves while the probe is slow, pauses at nothing, and grows by one for each
  calm reading. A message held back spends no delivery attempt (ADR-279).

  Background:
    Given a worker process whose outboxes share one database pressure gate

  @unit
  Scenario: A new gate starts by admitting one intent at a time
    When the gate has taken no reading yet
    Then it admits one intent and refuses a second while the first runs

  @unit
  Scenario: A calm probe grows the bound by one
    Given the probe answers quickly
    When the gate takes three readings
    Then it admits four intents at once

  @unit
  Scenario: A slow probe halves the bound and then pauses background work
    Given the gate admits eight intents at once
    When the probe turns slow for four readings in a row
    Then the bound goes to four, two and one, and then background work is paused

  @unit
  Scenario: Work resumes one intent at a time when the probe calms
    Given background work is paused
    When the probe answers quickly again
    Then the gate admits one intent at once

  @unit
  Scenario: A probe that fails reads as busy
    Given the gate admits two intents at once
    When the probe query fails
    Then the gate admits one intent at once

  @unit
  Scenario: A slow link is not mistaken for a busy database
    Given every probe takes the same time, above the floor
    When the gate takes readings
    Then the bound keeps growing

  @unit
  Scenario: Paused work restarts after the maximum pause
    Given background work has been paused for the maximum pause
    When an outbox asks to run an intent
    Then one intent is admitted
    And the next waits for another maximum pause while the probe stays slow

  @unit
  Scenario: Observe mode admits everything
    Given the gate is in observe mode and the probe is slow
    When outboxes ask to run intents
    Then every intent is admitted
    And each one that enforce mode would have held is counted

  @unit
  Scenario: Worker processes do not take their readings in step
    When two gates draw different jitter
    Then they wait different times before their next reading

  @unit
  Scenario: Outboxes sharing the gate lease no more than its bound between them
    Given a gate that admits four and two outboxes with a batch size of three
    When both drain at once
    Then the first leases three and the second one
    And the second leases three once the first drain has settled

  @unit
  Scenario: A message leased before the bound fell is handed back
    Given a drain that leased four messages and started two
    When a slow reading halves the bound to two
    Then the gate refuses the third

  @unit
  Scenario: A refused intent spends no attempt
    Given a leased message and a gate with no room
    When the dispatcher offers the message
    Then the lease is released and the message keeps its attempts
    And its handler never ran

  @unit
  Scenario: A held outbox keeps polling at its base interval
    Given a gate with no room
    When the outbox worker drains
    Then it leases nothing and does not back off its poll

  @unit
  Scenario: An outbox leases no more than the gate has room for
    Given a gate with room for two and a batch size of eight
    When the outbox worker drains
    Then it leases two messages
    And drains again at once when both were leased

  @unit
  Scenario: A runtime with the gate off leaves outbox work unbounded
    Given the gate mode is off
    When a process manager is registered
    Then its outbox runs with no gate

  @unit
  Scenario: A store that cannot be probed gets no gate
    Given the gate mode is enforce and a store with no probe
    When a process manager is registered
    Then its outbox runs with no gate

  @integration
  Scenario: Background work drops while the database is slow and no message is lost
    Given an outbox with a backlog and a database whose probe slows as handlers run
    When the worker drains the backlog
    Then the handlers running at once stay within the gate's bound
    And every message is delivered, none retired as dead, each on its first attempt

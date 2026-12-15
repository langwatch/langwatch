Feature: A job sent onto an open list wakes the listed consumer
  As the queue an upgrade's background steps and migration passes send their work through
  I want the listed consumer to claim a listed run's job as soon as it is sent
  So that a run sending a page at a time does not wait out the consumer's idle poll per page

  Registering a group on an open list pushes a listed signal, a list of its own beside the
  queue's shared wake-up signal. The listed consumer blocks on that list for at most a second
  while it waits for its next poll, and a pop ends the wait. A pop that lands while it is
  claiming makes its next wait end at once. The signal only moves a claim earlier: the claim,
  its order and its at-least-once delivery are unchanged, and the poll stays the fallback when a
  signal is lost or the consumer runs an older release.

  Background:
    Given a GroupQueue with its Lua scripts deployed and a listed consumer

  @unit
  Scenario: A listed signal ends the listed consumer's wait for its next poll
    Given the listed consumer is waiting for its next poll
    When the listed signal is pushed
    Then it claims at once
    And it never takes the queue's shared wake-up signal

  @unit
  Scenario: A listed consumer whose signal wait fails still claims at its poll
    Given the listed consumer's wait on the listed signal fails
    When its next poll comes due
    Then it claims as before

  @integration
  Scenario: A job sent onto an open list runs without waiting out the idle poll
    Given a listed run and an idle listed consumer
    When the run sends one job after another
    Then each job runs well within the consumer's idle poll

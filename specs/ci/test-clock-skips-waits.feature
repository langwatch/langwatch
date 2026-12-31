Feature: A jsdom suite does not wait for timers
  As a developer waiting on the jsdom suites
  I want the time a test only waits to be skipped
  So that a debounce or a closing menu costs what it computes, not what it lasts

  # A profile of the slowest monitor screen test had more than half of its time idle, on debounces,
  # animations and fixed pauses. The clock of a jsdom suite keeps up with real time
  # while a test works, and jumps to the next timer once nothing else is ready. See
  # dev/docs/best_practices/testing-speed.md.

  @unit
  Scenario: A jsdom suite skips waits unless it asks for real time
    Given a jsdom suite
    When the suite's config is resolved
    Then its clock skips waits
    But it runs in real time when the config asks for that, or when fast mode is off

  @unit
  Scenario: A wait on a timer is skipped
    Given a suite whose clock skips waits
    When a test waits nine seconds on a timer
    Then the clock moved nine seconds
    And the test did not take nine seconds

  @unit
  Scenario: Timers keep their order and their gaps
    Given a suite whose clock skips waits
    And a debounce of 400 milliseconds
    When the test waits 399 milliseconds
    Then the debounce has not run
    When the test waits one more millisecond
    Then it has

  @unit
  Scenario: What a timer resolved goes on before the next timer
    Given a suite whose clock skips waits
    And two timers due at the same time
    When the first resolves a promise whose continuation cancels the second
    Then the second does not run

  @unit
  Scenario: The callbacks of a frame run in a row
    Given a suite whose clock skips waits
    And two callbacks asked for the same animation frame
    When the first resolves a promise, sends a message and starts a timer
    Then only the promise's continuation runs before the second, as in a browser

  @unit
  Scenario: A wait for something on the screen gives up in real time
    Given a suite whose clock skips waits
    When a test looks for something that loads on demand
    Then the search ends after its limit in real time, not in the clock's

  @unit
  Scenario: A test that sets its own timers keeps them
    Given a suite whose clock skips waits
    When a test installs fake timers of its own
    Then only that test moves the clock

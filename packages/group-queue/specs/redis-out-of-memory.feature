Feature: A job failure from a full Redis is logged as an error
  Under noeviction a Redis past maxmemory answers every write with "OOM command
  not allowed". A job whose send was refused that way retries like any other,
  but the cause stops every queue, so its failed attempt is logged at error
  level with the next step, not at warn.

  @unit
  Scenario: A queue write refused for memory is told apart from other failures
    Given a job attempt fails because Redis answered "OOM command not allowed"
    When the queue records the failed attempt
    Then the failure is recognised as Redis out of memory, also through a wrapped cause
    And an unrelated failure is not

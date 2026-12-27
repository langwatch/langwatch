Feature: A job failure from a full Redis is logged as an error and loses no job
  Under noeviction a Redis past maxmemory answers every write with "OOM command
  not allowed". A job whose send was refused that way retries like any other,
  but the cause stops every queue, so its failed attempt is logged at error
  level with the next step, not at warn.

  A job never leaves the queue because a write was refused. A body over the
  inline limit is a write of its own: when it is refused, the job is re-staged
  with the body it already has. When the re-stage itself is refused, the worker
  finishes nothing, and the group's claimed record brings the whole claim back
  (claimed-job-recovery.feature).

  @unit
  Scenario: A queue write refused for memory is told apart from other failures
    Given a job attempt fails because Redis answered "OOM command not allowed"
    When the queue records the failed attempt
    Then the failure is recognised as Redis out of memory, also through a wrapped cause
    And an unrelated failure is not

  @unit @integration
  Scenario: A job whose new body cannot be written stays in the queue on the body it has
    Given a claimed job whose body is over the inline limit
    And a blob store that refuses writes
    When its handler fails, or waits on other work
    Then the job is re-staged with the body it was staged with
    And its attempt, its overload retries and the start of its wait are carried on
    And no job is counted as dropped

  @unit @integration
  Scenario: A refused re-stage of a batch sibling leaves the whole claim for recovery
    Given a claimed job with siblings drained into its batch
    When Redis refuses to put a sibling back
    Then the worker neither retries, blocks nor completes the claimed job
    And the refusal and the handler's own error are logged as errors
    And the claimed record still holds every job of the claim, so each runs once after its lease ends

  @integration
  Scenario: A refused re-stage in one group does not stop the groups claimed with it
    Given several groups claimed together
    When Redis refuses to put a sibling of one group back, before the call or after it failed
    Then only that group is left for recovery
    And every other group completes

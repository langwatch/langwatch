Feature: GroupQueue re-runs a job that waits on other work, without spending an attempt
  As the queue shared by every pipeline's jobs
  I want a handler that is waiting on work still running elsewhere to say so
  So that an expected wait re-runs after the delay it names and never uses up the job's
  attempts, blocks its group or dead-letters the job, however long the other work runs.

  A handler marks a wait by throwing a queue error with `waiting` and the delay it names.
  The queue re-stages the job after that delay (at least a second) on the same attempt: it
  writes no attempt to the group's retry chain, records no failure for the group and calls
  no failure audit, and it never exhausts on a wait, even past the attempt budget. A wait
  holds nothing: the group is released at once, so its other due jobs run while the job waits. A job the
  queue's definition says keeps its place is the exception: through a wait or a retry it holds the
  group and goes back ahead of the group's other jobs. Every wait counts on gq_jobs_waited_total and logs at
  debug; once a job has waited longer than the surfacing window (six hours) each wait logs at
  warn with when it started waiting and counts on gq_jobs_long_waits_total, so a wait that
  never ends is seen without blocking the group.
  An error that names a delay without the mark is still a failed attempt (an overload).

  @integration
  Scenario: A waiting job is re-staged after its delay on the same attempt
    Given a job whose handler waits once, naming a delay of a second and a half, then succeeds
    When the worker processes it
    Then it runs again no sooner than that delay, on its first attempt
    And the wait counts on gq_jobs_waited_total, not on gq_jobs_retried_total
    And it logs at debug and does not count as a long wait
    And its group records no failure

  @integration
  Scenario: A job at its attempt budget that waits is re-staged, not blocked
    Given a group whose retry chain has used every attempt of the budget
    And a job in it whose handler waits once, then succeeds
    When the worker processes it
    Then the job runs again on the same attempt and succeeds
    And its group is not blocked

  @integration
  Scenario: A wait longer than the surfacing window logs at warn and counts as a long wait
    Given a job that has been waiting longer than the surfacing window
    When its handler waits again
    Then the queue logs the wait at warn with when the job started waiting
    And the wait counts on gq_jobs_long_waits_total as well as on gq_jobs_waited_total
    And the job is re-staged on the same attempt and its group is not blocked

  @unit
  Scenario: The surfacing window counts from when the job started waiting
    Given a job that started waiting longer ago than the surfacing window
    When its handler waits again
    Then the wait is surfaced, keeping when the job started waiting
    And a job that started waiting within the window is not

  @integration
  Scenario: A delay without the wait mark still spends an attempt
    Given a job whose handler throws a queue error naming a delay but no wait, then succeeds
    When the worker processes it
    Then it runs again on its next attempt and counts as a retry, not a wait

  @integration
  Scenario: A waiting job lets its group's other jobs run, each on its first attempt
    Given a group holding a job that waits twice and then succeeds, followed by another job
    When the worker processes the group
    Then the other job runs at once on its first attempt, without sitting out the delay
    And the waiting job runs on its first attempt once it stops waiting
    And the group is never blocked and records no failure

  @integration
  Scenario: A job that keeps its place runs again before its group's other jobs
    Given a queue whose definition says a job keeps its place, and a group holding it and another job
    When the job waits, then fails once, then succeeds
    Then the other job runs only after it succeeded

  @integration
  Scenario: A job that keeps its place stays first while its body cannot be read
    Given a job that keeps its place, has waited, and whose stored body fails to be read once
    When another job of its group is due
    Then the other job runs only after it

  @integration
  Scenario: A job that keeps its place goes ahead of a job older than any held score
    Given a job that keeps its place, claimed, and a job of its group staged days ago
    When the first job goes back to the group, or its claim is recorded for a recovery
    Then it stands ahead of the older job

  # A job that waits is claimed and staged again, so the run's counts change without an end.
  @integration
  Scenario: A listed run that may only shrink ends while its jobs come back to wait
    Given a listed run of one job whose handler waits every time, told that only fewer jobs count
    When no job of it finishes for the run's time limit
    Then the run fails and says its work stopped draining

  @integration
  Scenario: A wait's start survives a failed attempt in between
    Given a job that waits, then fails once, then waits again
    When the worker processes it
    Then the second wait keeps the start of the first
    And so the surfacing window counts from the first wait

  @unit
  Scenario: A batch whose handler waits is kept whole, while a refusal is still narrowed
    Given a batch whose handler throws a wait
    When the batch fails
    Then it is not split, and every job in it waits
    And a permanent refusal in a batch of several groups is still narrowed to its group

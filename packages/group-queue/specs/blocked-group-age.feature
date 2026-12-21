Feature: The age of the oldest blocked group is a metric an alert can read
  As an operator on call for the group queue
  I want to know how long the oldest blocked group has been waiting for me
  So that a group blocked for days pages someone instead of sitting at a steady count

  # A blocked group stays blocked until an operator unblocks, retries, drains or
  # dead-letters it: nothing expires it. gq_blocked_groups is a count, and a count
  # that sits at 21 for two weeks looks the same as 21 fresh failures.
  #
  # The block records when it happened (`blockedAt`, Redis server time) in the
  # group's error hash, which every exit path already deletes. A group blocked
  # before that field existed reads from its blocked job's time (the error hash's
  # `timestamp`), else its head job's score: never later than the block, so the
  # age can only read high for those groups, never hide one.
  #
  # Labels are those of gq_blocked_groups (queue_name, pipeline_name, job_type,
  # job_name); a tenant or group id is never a label value. Every worker publishes
  # the same shared value, so an alert takes max by (queue_name).
  # Runbook: dev/docs/runbooks/group-queue-blocked-groups.md

  @integration
  Scenario: A blocked group's age grows from when it was blocked
    Given a queue whose handler throws a non-retryable error
    When a job for pipeline "trace_processing" and job "traceSummary" fails and its group is blocked
    Then the group's error record holds the time it was blocked
    And gq_oldest_blocked_age_milliseconds reports an age under that pipeline and job
    And a later cycle reports a larger age

  @integration
  Scenario: A block whose error carries no message still records when it was blocked
    Given a job that fails with an error whose message is empty
    When its group is blocked
    Then the group's error record holds the time it was blocked
    And it names the failure with a fixed sentence rather than an empty message

  @unit
  Scenario: The oldest blocked age is the longest-blocked group per pipeline and job
    Given two blocked groups of one job, blocked ten minutes and two days ago
    And one blocked group of another job, blocked an hour ago
    When the metrics collector runs a cycle
    Then the first job's series reads two days
    And the other job's series reads one hour

  @unit
  Scenario: A group blocked before the blocked time was recorded reads from its blocked job
    Given a blocked group whose error record has no blocked time but the blocked job's time
    And a blocked group with no error record at all
    When the metrics collector runs a cycle
    Then the first reads its age from the blocked job's time
    And the second reads its age from its head job's score

  @unit
  Scenario: A job whose blocked groups were all cleared reads zero
    Given a job had a blocked group in the previous cycle
    And it has since been unblocked
    When the metrics collector runs a cycle
    Then that job's gq_oldest_blocked_age_milliseconds series reads 0

  @unit
  Scenario: Unreadable blocked times do not stop the cycle
    Given the blocked-time script fails
    When the metrics collector runs a cycle
    Then no blocked age is published for those groups
    And gq_blocked_groups still counts them

  @unit
  Scenario: A failed read keeps the last age instead of reading zero
    Given a cycle reported a job's oldest blocked age
    And the next cycle cannot read when its groups were blocked
    When that cycle runs
    Then the job's series keeps its last age rather than reading 0
    And a warning names the queue

  @unit
  Scenario: A failed blocked-set scan keeps the last age instead of reading zero
    Given a cycle reported a job's oldest blocked age
    And the next cycle cannot scan the blocked set
    When that cycle runs
    Then no blocked age is written, neither 0 under the job nor 0 under the queue
    And a warning names the queue

  @integration @regression
  Scenario: A blocked group keeps its whole backlog through quiet hours and the reaper
    Given a group blocked after its job used up its retries
    And three more matches are staged into it while it is blocked
    When the queue goes quiet for longer than the six-hour safety-net window and the reaper applies
    Then the group's jobs and data keys carry no expiry
    And the reaper deletes only a stranded group, never the blocked one
    And the blocked group still holds all four jobs and records when it was blocked

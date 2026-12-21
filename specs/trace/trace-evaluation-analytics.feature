Feature: Each evaluation's outcome is kept beside its trace's columns

  The stock widgets that join an evaluation to its trace read trace_evaluation_analytics: one live
  row per evaluation, its trace's columns copied byte for byte from trace_analytics. The outcome
  is recorded on the trace, the trace analytics fold keeps it, and the rows are written collapsing
  so readers sum Sign and never need FINAL. Why: modules/trace/adrs/003.

  @unit
  Scenario: An evaluation's outcome is recorded on its trace
    Given a stored trace and a reported evaluation of it
    When the trace subscriber handles the report
    Then a recordEvaluationOutcome command names the trace, stamped with the trace's OccurredAt
    And its idempotency key names the evaluation event

  @unit
  Scenario: A completed evaluation takes its identity from evaluation's run
    Given a stored trace and an evaluation run on it that has just completed
    When the trace subscriber handles the completion
    Then the recorded outcome carries the run's evaluator name and guardrail flag

  @unit
  Scenario: An evaluation of a trace not stored yet is retried within the wait
    Given an evaluation whose trace is not stored, appended at most an hour ago
    When the trace subscriber handles it
    Then no outcome is recorded
    And the delivery throws a planned wait, so the queue retries it without spending an attempt or counting a failure

  @unit
  Scenario: A completed evaluation whose run is not readable yet waits for it
    Given a completed evaluation whose run evaluation has not written yet, appended at most a quarter hour ago
    When the trace subscriber handles the completion
    Then no outcome is recorded
    And the delivery throws a planned wait of five seconds while the completion is under a minute old
    And of a minute after that

  @unit
  Scenario: A completed evaluation whose run is still not readable after the wait fails its delivery
    Given a completed evaluation whose run is still not readable a quarter hour after it was appended
    When the trace subscriber handles the completion
    Then the delivery fails as an ordinary retry, naming no wait
    And so the job dead-letters once its attempts are spent, rather than being dropped

  @unit
  Scenario: An evaluation of a trace not stored yet looks again a minute later, then every quarter hour
    Given an evaluation whose trace is not stored
    When the trace subscriber handles it within the wait
    Then the delivery names a minute's wait while the evaluation is under a minute old
    And a quarter hour's wait after that
    And the trace is looked for five times within the hour

  @unit
  Scenario: A trace's backed-up evaluation outcomes are recorded in one send
    Given several reported evaluations of a stored trace delivered as one batch
    When the trace subscriber handles the batch
    Then the trace's OccurredAt is read once
    And every outcome is recorded in one batched send, each under its own evaluation event's key
    And a batch where no outcome names a trace sends nothing and logs each skip

  @unit
  Scenario: A trace not stored yet does not hold back the outcomes of a stored one in its batch
    Given a batch holding an evaluation of a stored trace and one of a trace not stored yet
    When the trace subscriber handles the batch within the wait
    Then the stored trace's outcome is recorded first
    And the delivery then fails with the shortest wait of the outcomes still waiting
    And the retried batch records that outcome again under the same key, which the event store drops

  @unit
  Scenario: An outcome in a batch takes its trace's OccurredAt only within its own lookup range
    Given a batch of two reported evaluations of one stored trace, one evaluated days before the trace
    When the trace subscriber handles the batch
    Then the outcome whose own lookup range holds the trace's OccurredAt is recorded
    And the other waits or is skipped exactly as if its trace had been looked up alone
    And the time its wait counts to is read after the trace lookup returns

  @unit
  Scenario: Reported outcomes queue per tenant and trace
    Given reported evaluations of two traces of a tenant, and of the same trace in another tenant
    Then each tenant and trace is its own queue group, so a trace still waiting holds back no other trace
    And an evaluation naming no trace queues by its own evaluation
    And the reported lane and the recordEvaluationOutcome command coalesce up to the trace correlation batch size

  @unit
  Scenario: An evaluation naming no trace is not retried
    Given an evaluation whose trace id is blank
    When the trace subscriber handles it
    Then no outcome is recorded, the delivery completes at once and the skip is logged

  @unit
  Scenario: An evaluation naming the all-zero trace looks for it once
    Given an evaluation whose trace id is all zeros
    When the trace subscriber handles it
    Then the outcome is recorded if a trace is stored under that id
    And otherwise the delivery completes at once and the skip is logged

  @unit
  Scenario: An evaluation of a trace still not stored after the wait records nothing
    Given an evaluation whose trace is not stored, appended over an hour ago
    When the trace subscriber handles it
    Then no outcome is recorded and the skip is logged

  @unit
  Scenario: The fresher outcome of an evaluation wins
    Given a trace whose fold holds an evaluation's outcome
    When an older outcome of the same evaluation arrives after it
    Then the fold keeps the fresher outcome

  @unit
  Scenario: An outsized evaluator name and label are truncated
    Given a stored trace and a reported evaluation whose evaluator name and label exceed 256 characters
    When the trace subscriber handles the report
    Then the recorded name and label are each truncated to 256 characters

  @unit
  Scenario: An evaluation time far from its trace is clamped
    Given a stored trace and a reported evaluation timed a year ahead of now or ten days before the trace
    When the trace subscriber handles the report
    Then the recorded evaluation time is clamped to now plus five minutes or one day before the trace

  @unit
  Scenario: A trace's fold refuses a new evaluation past 200 and keeps every one it holds
    Given a trace whose fold holds 200 evaluations' outcomes, each with its row written
    When an outcome of a 201st evaluation arrives
    Then the fold and the live rows still hold the same 200 evaluations
    And a fresher outcome of an evaluation it holds still replaces the old one

  @unit
  Scenario: A cached fold state flipped back writes the original row again
    Given a trace whose fold state is held in the fold cache after each store
    When its evaluation's outcome changes from A to B and back to A
    Then exactly one evaluation row is live, carrying A's content

  @unit
  Scenario: A new evaluation writes one row
    Given a trace with no evaluation rows
    When its fold stores a first outcome
    Then the evaluation's row is written once at revision 1
    And the trace row records the digest of the rows it left

  @unit
  Scenario: A copied trace column change writes a retraction pair
    Given a trace whose evaluation row is stored
    When the trace's topic changes and the fold stores again
    Then the stored row is written again with sign -1 and its own revision
    And the new row is written with sign +1 and the next revision
    And one row is live, carrying the new topic

  @unit
  Scenario: Unchanged rows write nothing
    Given a trace whose evaluation rows match its folded state
    When the fold stores again with nothing changed
    Then no evaluation row is written and no live row is read

  @unit
  Scenario: A live group whose signs sum to -1 writes no repair +1
    Given an evaluation whose current row is live and whose old content reads as a group summing to -1
    When the fold diffs its wanted rows against those live rows
    Then no evaluation row is written

  @unit
  Scenario: A live group whose signs sum to 2 writes no extra -1
    Given an evaluation whose current row reads as one group summing to 2
    When the fold diffs its wanted rows against those live rows
    Then no evaluation row is written
    And a change of that row writes one -1 for it and the new row at the next revision

  @unit
  Scenario: A crash between the two writes heals
    Given an evaluation row written whose trace row write was lost
    When the fold stores the same state again
    Then no evaluation row is written again
    And the trace row records the rows' digest

  @unit
  Scenario: Unreadable stored outcomes are rebuilt from the trace's events, never stored over
    Given a trace row whose stored evaluation outcomes do not decode
    When the fold reads that row back
    Then the read reports the row undecodable rather than a state with no outcomes
    And the fold rebuilds the trace from its events instead of storing over the row

  @unit
  Scenario: Evaluation rows keep async inserts and plain reads while the quorum flag is off
    Given the evaluation analytics quorum flag is off, its default
    When evaluation rows are written and the live rows are read back
    Then the insert is asynchronous and the read carries no extra settings

  @unit
  Scenario: Evaluation rows are written by quorum and read sequentially while the quorum flag is on
    Given the evaluation analytics quorum flag is on
    When evaluation rows are written and the live rows are read back
    Then the insert is synchronous by quorum and the read is sequentially consistent

  @unit
  Scenario: A replay from scratch writes no duplicate
    Given a trace whose evaluation rows are stored
    When a replay folds the trace again from no state
    Then no evaluation row is written again

  @unit
  Scenario: The backfill records each recent outcome on its trace once
    Given a project with finished evaluations of the last 62 days on stored traces
    When the record step runs
    Then each outcome is sent once, keyed by its evaluation id and stamped with its trace's OccurredAt

  @unit
  Scenario: The backfill skips a project archived since its evaluations
    Given a project archived since its evaluations, and a live project with a recent outcome
    When the record step runs
    Then the archived project is skipped, counted once with its id kept, and the live project's outcome is still sent

  @unit
  Scenario: The backfill still fails on any other error
    Given a project whose outcomes cannot be read for another reason
    When the record step runs
    Then the step fails

  @unit
  Scenario: A checkpoint saved before projects could be skipped still resumes
    Given a record step checkpoint saved before skipped projects were counted
    When the record step resumes from it
    Then it reads it with no skipped projects

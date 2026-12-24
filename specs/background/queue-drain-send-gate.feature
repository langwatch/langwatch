Feature: A queue drain accepts the work it is producing

  When a worker pod receives SIGTERM the group queue stops claiming new jobs
  and drains the ones it holds. Those jobs are not inert while they finish:
  they store events and dispatch them onward. The queue must accept that
  fan-out, because it is the work the drain exists to complete.

  # Why this exists — 2026-08-24 prod
  #
  # Every worker rollout shed a burst of "Failed to dispatch event to
  # subscriber queue", all carrying the same cause:
  #
  #   Cannot send to queue after shutdown has been requested
  #
  # 1,185 of them across two deploys in one morning, ~200 more on the next,
  # and none outside a rollout window.
  #
  # There is ONE global group queue. The projection, subscriber, map and fold
  # "queues" are facades over it, so close() set shutdownRequested on the very
  # queue it was about to drain, and send() refused from that instant. A job
  # still in flight stored its events, dispatched them onward, and the queue
  # rejected the work its own drain was producing.
  #
  # Nothing above retried it. The projection router collects the failure, the
  # event-sourcing service catches the AggregateError and carries on, so the
  # job SUCCEEDS while its projections never see those events. The events are
  # durable in the event store; the projections built from them quietly skip a
  # rollout's worth, and nothing reports a gap.
  #
  # Refusing was never protecting anything. send() stages into Redis over
  # redisConnection, and the drain does not close it — only the blocking
  # connection goes, and the shared connections are closed afterwards by
  # App.close, once the drain has finished. Staged work is durable and shared,
  # so a job staged during a drain is picked up by another pod. Throwing turned
  # work that would have survived into work that was lost.
  #
  # The gate belongs at the END of the drain, not the start of it.

  @unit @drain-send-gate
  Scenario: Work produced by an in-flight job during the drain is still staged
    Given a queue that has begun draining
    When a job still in flight stages downstream work
    Then the work is staged rather than refused
    So that a drain cannot destroy the work it exists to finish

  @unit @drain-send-gate
  Scenario: Batched work produced during the drain is also staged
    Given a queue that has begun draining
    When a job still in flight stages a batch of downstream work
    Then the batch is staged rather than refused

  @unit @drain-send-gate
  Scenario: Staging is refused once the drain is over
    Given a queue whose drain has finished
    When anything tries to stage more work
    Then it is refused, naming shutdown as the reason
    So that nothing stages into transports that are about to go

  @unit @drain-send-gate
  Scenario: A drain that overran its budget still closes the gate
    Given a queue whose drain overran its budget and was abandoned
    When anything tries to stage more work
    Then it is refused
    So that the gate does not depend on the drain ending well

  @unit @drain-send-gate
  Scenario: The dispatcher stops claiming new jobs as soon as shutdown starts
    Given a queue that has begun draining
    Then it claims no further jobs
    So that accepting the fan-out finishes in-flight work without starting more

  # The gate is per processor, and the producer is its own processor
  #
  # 2026-10-20 prod: every worker rollout logged a burst of
  #
  #   Cannot send to queue after its drain has finished
  #
  # from the projection router (1,689 in the ten minutes of one rollout), with
  # its siblings "Event subscriber dispatch failed", "Failed to dispatch event
  # to subscriber queue" and "Failed to dispatch batch of events to map/fold
  # projection queue".
  #
  # The gate above was right for one processor that both stages and consumes.
  # The capability split gave the eventing queue a producer processor and
  # separate consumer processors, and the adapter closed the PRODUCER FIRST.
  # A producer has no dispatcher and nothing in flight, so its close finished
  # at once and closed its gate, and only then did the consumers start
  # draining. Every job still in flight sent its fan-out into a producer whose
  # "drain" had already finished.
  #
  # The fix is the order: consumers drain first, the producer closes after
  # them. What is left is a consumer drain that overran its budget and was
  # abandoned: that job is still running, and its sends are refused. Each such
  # refusal is already kept for re-drive (a hand-off, or a fold job that fails
  # and retries), so the log line is a warning that names the reason, not a
  # platform error. Every other dispatch failure is still an error.
  #
  # The stores (Prisma, Redis, ClickHouse) close after the queue drain; that
  # order is pinned in worker-graceful-shutdown.feature ("The queue drain
  # completes before any connection is closed").

  @integration @regression @drain-send-gate
  Scenario: A job still draining at shutdown stages its fan-out through the same queue
    Given an eventing queue whose consumer holds a job that is still running
    When the queue closes
    And the job then stages downstream work on the same queue
    Then the work is staged rather than refused
    So that a rollout cannot drop the fan-out of the work it is draining

  @unit @regression @drain-send-gate
  Scenario: The producer closes only after every consumer has drained
    Given an eventing queue with a consumer that is still draining
    When the queue closes
    Then the producer is not closed until the consumer's drain has finished

  @unit @regression @drain-send-gate
  Scenario: A consumer drain that fails still closes the producer
    Given an eventing queue whose consumer drain fails
    When the queue closes
    Then the producer is still closed
    And the close reports the drain failure, even if the producer's own close also fails

  @unit @regression @drain-send-gate
  Scenario: A failed drain does not close the producer while another consumer drains
    Given an eventing queue with one consumer whose drain fails and another still draining
    When the queue closes
    Then the producer is not closed until the other consumer's drain has finished

  @unit @regression @drain-send-gate
  Scenario: A refusal after the drain is typed, and recognised across package copies
    Given a queue whose drain has finished
    When anything tries to stage more work
    Then the refusal is a QueueStagingClosedError
    And an error carrying that name from another copy of the package is recognised too

  @unit @regression @drain-send-gate
  Scenario: A refusal wrapped by the caller is still recognised
    Given a queue whose drain has finished
    And a caller that wraps the refusal in its own error, keeping it as the cause
    When the wrapped error is checked
    Then it is recognised as a refusal after the drain
    And an error whose causes hold no such refusal is not

  @unit @regression @drain-send-gate
  Scenario: A dispatch refused because the drain already ended is a warning
    Given a queue whose drain has finished during shutdown
    When the projection router dispatches events to it
    Then the refusal is logged at warning level with the reason
    And the events are still kept for re-drive

  @unit @regression @drain-send-gate
  Scenario: Any other dispatch failure is still an error
    Given a queue that refuses a dispatch for any other reason
    When the projection router dispatches events to it
    Then the failure is logged at error level

  # A command sent after the drain is handed off, not dropped
  #
  # A request or job that outlives the drain grace still sends commands: an
  # evaluate call reporting its verdict, a trace trigger queueing an online
  # evaluation, a retry of a judge that was not up. Those sends were refused
  # and the work was lost, so a trace missed its evaluation result. A command
  # send refused because the drain has finished is recorded in the hand-off
  # outbox (the rows a lane that fails to stage already gets) and staged again
  # by the next process, with what is left of its delay and its original dedup.

  @unit @regression @drain-send-gate
  Scenario: A command sent after the drain has finished is recorded for re-send
    Given a queue whose drain has finished
    When a command is sent on it
    Then the send succeeds
    And one hand-off row holds the command, its payload, its delay and its dedup id

  @unit @regression @drain-send-gate
  Scenario: A recorded command is staged again by the next process, once
    Given a command recorded in the hand-off outbox after a drain
    When the hand-off outbox drains twice on an open queue
    Then the command is staged once, with its dedup id and what is left of its delay

  @unit @regression @drain-send-gate
  Scenario: A recorded command that was exempt from the backlog bound is staged again exempt
    Given a command sent exempt from its tenant's backlog bound, and one sent without
    And a drain refused both, so both are recorded in the hand-off outbox
    When the hand-off outbox drains on an open queue
    Then the first is staged exempt from the bound again, and the second is not

  @unit @regression @drain-send-gate
  Scenario: A worker without command hand-offs leaves recorded commands alone
    Given a command recorded in the hand-off outbox after a drain
    When a worker that hosts only the lane hand-off outbox drains it
    Then the command row is not claimed, attempted or dead
    And a worker with command hand-offs stages it afterwards

  @unit @regression @drain-send-gate
  Scenario: A batch of commands refused after the drain is recorded whole
    Given a queue whose drain has finished
    When a batch of commands is sent on it
    Then each command of the batch has its own hand-off row

  @unit @regression @drain-send-gate
  Scenario: Commands sent one by one after the drain are each recorded
    Given a queue whose drain has finished part way through a send of several commands
    When the commands are sent one by one, each with its own answer
    Then each refused command has its own hand-off row
    And every command is answered as staged

  @unit @regression @drain-send-gate
  Scenario: A command refused for any other reason still fails the send
    Given a queue that refuses a send for a reason other than a finished drain
    When a command is sent on it
    Then the send fails with that reason
    And no hand-off row is written

  @unit @regression @drain-send-gate
  Scenario: A command the outbox cannot record still fails the send
    Given a queue whose drain has finished
    And a hand-off outbox that refuses the write
    When a command is sent on it
    Then the send fails with the drain refusal, so the caller can still answer retryable

  @unit @regression @drain-send-gate
  Scenario: A refused command keeps only what is left of its lane's default delay
    Given a command whose lane delays every send by default
    And a queue whose drain has finished
    When the command is sent on it without naming a delay
    Then the hand-off row records the lane's delay
    And the next process stages it with only the rest of that delay

  @unit @regression @drain-send-gate
  Scenario: Identical commands without deduplication each keep their own row
    Given a queue whose drain has finished
    When the same command without deduplication is sent on it twice
    Then each send has its own hand-off row

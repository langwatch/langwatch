Feature: Triggering online evaluations from an ingested trace

  Evaluation subscribes to trace's span_received and origin_resolved facts and reads
  the folded trace summary. Every trace with a resolved origin is offered to the project's enabled
  on-message monitors, one evaluation command per monitor. Three guards stand
  in front of that dispatch, and each of them exists because of an incident.

  The loop guard is the one that costs money when it fails. An online
  evaluator's workflow emits its own spans; those spans arrive as a trace; that
  trace would trigger the same monitors, whose spans would trigger them again.
  Nothing bounds it but the bill. It happened on 2026-05-11.

  @unit
  Scenario: A span emitted by an evaluator never triggers another evaluation
    Given a span carrying a causality depth of one or more
    When the evaluation trigger runs
    Then no evaluation is dispatched
    And the refusal is counted with the reason the guard fired for

  @unit
  Scenario: A depth of zero is a fresh trace and still dispatches
    Given a span carrying a causality depth of zero
    When the evaluation trigger runs
    Then the evaluation is dispatched, because a re-run of the customer's own app is allowed

  @unit
  Scenario: The loop guard has a system kill switch
    Given the system flag ops_es_causality_loop_guard_disabled is on
    When a span carrying a causality depth arrives
    Then the guard is bypassed and the dispatch proceeds
    And the bypass is logged, so an operator can see the switch is thrown

  @unit
  Scenario: The depth is read from any OTLP encoding
    Given a causality depth encoded as an integer, a string, a double or a bare value
    When the guard reads it
    Then a positive depth blocks and anything else does not

  @unit
  Scenario: A span with no depth attribute is depth zero
    Given a span with no causality depth attribute
    When the guard reads it
    Then the span is treated as depth zero

  @unit
  Scenario: The depth attribute key is a wire format
    Given the evaluator runtime stamps the depth under one attribute key
    When the guard looks for it
    Then only that exact key is read, because a rename on either side removes the guard silently

  @unit
  Scenario: A trace past the processing cap stops being evaluated
    Given a trace whose span count has reached the fold's processing cap
    When the evaluation trigger runs
    Then no evaluation is dispatched
    And the spans are still stored and the trace stays queryable, because we drop the work and never the data

  @unit
  Scenario: The processing cap is the fold's own cap
    Given the summary fold stops deriving past a span count
    When the evaluation trigger reads its cap
    Then it is the same number

  # A summary that folds after the settle is expected under a backlog, not a fault: counting
  # it as a failed attempt set off retry-rate alarms for single tenants and used up attempts.
  @unit
  Scenario: A trace whose summary has not folded makes the trigger wait without failing
    Given a span or an origin resolution for a trace
    And the trace's summary has not folded when the settle window ends
    When the evaluation trigger runs within half an hour of trace appending the event
    Then no evaluation is dispatched
    And the job throws a planned wait, so the queue re-runs it without spending an attempt or counting a failure

  @unit
  Scenario: The trigger looks for a lagging summary less often the longer it waits
    Given a trace whose summary has not folded
    When the evaluation trigger waits for it
    Then the wait it names is half the time waited since trace appended the event
    And never less than five seconds nor more than five minutes
    And the wait counts from when trace appended the event, not from the event's back-dated time

  @unit
  Scenario: A trace whose summary never folds completes once the wait is over
    Given a span or an origin resolution for a trace whose summary has still not folded
    When the evaluation trigger runs more than half an hour after trace appended the event
    Then no evaluation is dispatched and the job completes with a warning
    And no further wait is scheduled, because unbounded waits held a queue group per such trace

  @unit
  Scenario: A trace whose summary has folded is evaluated, however long it waited
    Given a span for a trace whose summary has folded
    When the evaluation trigger runs on its first look or after the wait is over
    Then the evaluation is dispatched

  @unit
  Scenario: A synthetic event span never re-triggers evaluation
    Given a synthetic feedback span posted through the track-event route
    When the relevance guard runs
    Then the event is refused before it is enqueued

  @unit
  Scenario: One evaluation command is sent per monitor
    Given a project with several enabled on-message monitors
    When a trace is dispatched
    Then each monitor gets its own command carrying its own identity
    And an evaluator's own name wins over the monitor's when it has one

  @unit
  Scenario: Each evaluation gets its own identifier
    Given several monitors for one trace
    When the commands are built
    Then each carries a distinct evaluation id with the platform's evaluation prefix

  @unit
  Scenario: The command carries the trace fields preconditions match on
    Given a trace with metadata, labels, topics and models
    When the commands are built
    Then each carries those fields, with reserved metadata keys excluded and malformed labels ignored

  @unit
  Scenario: One monitor's failed send does not stop the others
    Given a queue that rejects one monitor's command
    When the trace is dispatched
    Then the remaining monitors are still dispatched and the failure is logged

  @unit
  Scenario: A project with no monitors sends nothing
    Given a project with no enabled on-message monitors
    When a trace is dispatched
    Then no command is sent

  @unit
  Scenario: A project with no monitors does not read or wait for the trace summary
    Given a project with no enabled on-message monitors
    When the evaluation trigger runs for a trace, whether or not its summary has folded
    Then the trace summary is never read
    And the job completes without waiting, so a bulk import costs no summary reads

  @unit
  Scenario: The trigger's lanes are evaluation's own
    Given the worker hosts trace and evaluation
    When evaluation's pipeline registers its reactions to trace's span facts
    Then the trigger runs on evaluation_processing's own lanes and none remains on trace_processing

  @unit
  Scenario: Trigger jobs the previous release queued on trace run on evaluation's lanes
    Given the previous release queued span_received and origin_resolved jobs under "trace_processing:reactor:evaluationTrigger"
    When evaluation's pipeline registers its reactions to trace's span facts
    Then it aliases that key to "traceEvaluationTrigger" for span_received and "traceOriginEvaluationTrigger" for origin_resolved, for one release

  @unit
  Scenario: SDK-evaluation jobs the previous release queued on trace run on evaluation's lane
    Given the previous release queued span_received jobs under "trace_processing:reactor:customEvaluationSync"
    When evaluation's pipeline registers its reactions to trace's span facts
    Then it aliases that key to "traceCustomEvaluationSync", for one release

  @unit
  Scenario: A process with no trace reactions declares no alias of trace's lanes
    Given a process where no trace pipeline runs
    When evaluation's pipeline is built
    Then it carries no alias of a trace lane, so it never claims a job it has no lane for

  @unit
  Scenario: The evaluation trigger composes from published services
    Given a process holding a monitor service, a feature-flag service and an evaluation queue
    When the evaluation trigger is composed
    Then it builds over the narrow monitor and dispatch ports

  @unit
  Scenario: The composed path dispatches one evaluation per monitor
    Given the composed evaluation trigger
    When a trace is ingested
    Then a command is sent for the project's monitor

  @unit @unimplemented
  # The dedup identity is minted by the evaluation module's command dispatcher; trace only sends.
  Scenario: The dedup key is the evaluation command's own
    Given the composed evaluation trigger
    When the queue asks for a command's deduplication key
    Then it is exactly the key the evaluation command mints

  @unit
  Scenario: The composed loop guard refuses an evaluator's own span
    Given the composed evaluation trigger
    When a span carrying a causality depth arrives
    Then nothing is dispatched and the refusal is counted

  @unit
  Scenario: A redelivered trace event evaluates once
    Given the same span event is handled twice
    When both dispatches reach the queue
    Then both carry the same command identity, so one evaluation runs and one charge lands

  @unit
  Scenario: The command identity ignores the freshly minted evaluation id
    Given each delivery mints a new evaluation id
    When the command is queued twice for one trace and monitor
    Then the two commands carry different evaluation ids over the same trace and evaluator

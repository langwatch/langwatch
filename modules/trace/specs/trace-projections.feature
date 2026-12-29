Feature: Trace rollups and span storage fold idempotently

  A trace rolled up or a span stored twice must not double a total, and a
  subscriber must only ever act on the origin it was built to guard.

  # trace-rollup.projection.ts, span-storage.projection.ts,
  # trace-attribute-cap.rules.ts, trace-payload-cap.rules.ts,
  # trace-retention-floor.service.ts

  @unit
  Scenario: The worker's trace folds read through the Redis fold cache under main's keyspaces
    Given the worker's trace pipeline built over the process's Redis
    When the summary and analytics folds store one trace's state
    Then each is cached under main's keyspace, trace_summaries and trace_analytics
    And a cache miss falls through to the durable projection

  @unit @unimplemented
  Scenario: A trace rolled up twice reports one set of totals, not doubled ones
    Given a trace whose spans have already been rolled up
    When the same spans are folded again
    Then the totals are unchanged

  @unit
  Scenario: A trace rollup projection totals a call the same as every other pricing surface
    Given one model call priced by every server-side surface
    When the rollup projection totals it
    Then its total matches every other surface's price for the same call

  # Feedback is stored as a span without a parent, so it looks like the root of a trace.
  @unit
  Scenario: A feedback event is not counted as a trace of its own
    Given a trace that got a thumbs up through the events endpoint
    When the rollup projection counts its spans
    Then the rollup holds one trace, as trace_summaries does
    And the feedback span still counts as a span

  @unit @unimplemented
  Scenario: A late-arriving span updates the rollup it belongs to
    Given a trace already rolled up
    When a further span for that trace arrives
    Then the rollup includes it

  @unit @unimplemented
  Scenario: A span exceeding the attribute cap is stored truncated, not rejected
    Given a span whose attributes exceed the cap
    When it is stored
    Then it is kept with its attributes truncated and the truncation is recorded

  @unit @unimplemented
  Scenario: A subscriber only acts on events from the origin it guards
    Given an event produced by another origin
    When the guarded subscriber receives it
    Then it takes no action

  @unit @unimplemented
  Scenario: A trace read below the retention floor returns nothing rather than stale data
    Given a project whose retention window has passed for a trace
    When the trace is read
    Then it is reported as unavailable

  @unit
  Scenario: A first trace on a deployment with no product-analytics sink logs no metadata failure
    Given no product-analytics sink is composed
    When a project's first real trace is processed
    Then the project is marked integrated
    And no "Failed to update project metadata" error is logged

  @unit
  Scenario: A trace fold job main queued without event metadata parses on this worker
    Given main queued a log-contributed or metric-correlated event with no metadata field
    When this release's worker parses the queued trace fold job
    Then the event parses and folds instead of blocking its trace's group

  @unit
  Scenario: A span_received job main queued without span ids in its metadata parses on this worker
    Given main queued a span_received event read back from the event log, its metadata only a traceparent or absent
    When this release's worker parses it for a peer subscriber such as traceEvaluationTrigger or traceSpanMetricsSync
    Then the event parses and runs instead of being refused and blocking its trace's group

  # #9575: trace_summaries ids keep the KSUID byte layout their row was stored with.
  @unit
  Scenario: A trace summary stored before its id layout was recorded keeps its id on the next write
    Given a trace summary row stored without an IdLayout
    When the summary fold reads it back and writes it again
    Then its id is derived in the legacy layout, exactly as it was stored
    And the row records the layout "v1-legacy"

  @unit
  Scenario: A rebuilt trace summary keeps the id layout of its row
    Given a stored trace summary in the legacy layout, or one stored before layouts were recorded
    When the trace is folded again from its event log
    Then the summary is written in the legacy layout
  @unit
  Scenario: A new trace summary mints a corrected id and records its layout
    Given a trace that was never stored
    When its first span is folded and the summary written
    Then its id is derived in the corrected layout
    And the row records the layout "v2"

  @unit
  Scenario: A trace summary records when its first span arrived
    Given a trace whose first span waited in our queues before it was folded
    When that span and a later one are folded and the summary written
    Then the row records when the first span arrived
    And reading the row back gives the same time

  @unit
  Scenario: A summary stored without its first arrival never takes a later span's
    Given a trace summary with spans, stored by a release that did not record the first arrival
    When another span is folded and the summary written
    Then the row still records no first arrival

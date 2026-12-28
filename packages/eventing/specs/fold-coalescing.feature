Feature: Group-coalesced fold projections

  Fold projections accumulate state by reading the previous state, applying one
  event, and writing it back. Processed one event at a time, a single aggregate
  with N queued events costs N load+store round-trips over a state that grows
  with N — O(n²) on the accumulated state, which on a single-threaded Redis
  command path stalls the whole queue once a group backs up.

  # Why this exists — incident 2026-05-26
  #
  # A 233-span trace (a 50-turn red-team run, no media) backed its fold group
  # up. Each queued span re-read and re-wrote the multi-MB accumulated state,
  # 233 times, diverging instead of draining. Shrinking the payload only lowers
  # the constant; the structural maps (events, span costs, per-role spans) grow
  # with span count regardless. The fix is to drain a backed-up group's queued
  # events and fold them in a single load/apply/store cycle: O(n) for the
  # backlog, self-healing instead of diverging. When the queue keeps up, batches
  # are size 1 and the per-event path is unchanged.

  Background:
    Given a fold projection registered on the GroupQueue with coalescing enabled

  @unit @coalescing @fold
  Scenario: Folding several events reads once and stores once
    Given an aggregate with three queued events
    When the events are folded as one batch
    Then the store is read once and written once
    And the result reflects all three events

  @unit @coalescing @fold
  Scenario: Coalesced fold equals sequential folding
    Given the same three events for one aggregate
    When they are folded as one batch
    And separately folded one event at a time
    Then both produce the same final state

  @unit @coalescing @fold
  Scenario: Out-of-order events are folded in occurredAt order
    Given a batch of events received out of occurredAt order
    When the batch is folded
    Then the events are applied in occurredAt order

  @unit @coalescing @subscribers
  Scenario: Coalescing still dispatches per-span subscribers for every event
    Given a coalesced batch of several events for one aggregate
    And a subscriber that is not keyed on the aggregate
    When the batch is folded
    Then the fold state is loaded and stored once
    And that subscriber is dispatched once per event, in occurredAt order

  @unit @coalescing @subscribers
  Scenario: Subscribers keyed on the aggregate are dispatched once per coalesced batch
    Given a coalesced batch of five events for one aggregate
    And a subscriber whose deduplication id is the same for every event in the batch
    When the batch is folded
    Then the subscriber is dispatched once
    And it receives the last event in occurredAt order

  @unit @coalescing @subscribers
  Scenario: Subscribers keyed per event are still dispatched for every event
    Given a coalesced batch of five events for one aggregate
    And a subscriber whose deduplication id includes the event id
    When the batch is folded
    Then the subscriber is dispatched five times

  @unit @coalescing @subscribers
  Scenario: Subscribers without a deduplication id are dispatched for every event
    Given a coalesced batch of five events for one aggregate
    And a subscriber with no deduplication id
    When the batch is folded
    Then the subscriber is dispatched five times

  @unit @coalescing @subscribers
  Scenario: The relevance check still filters events before collapsing
    Given a coalesced batch of five events for one aggregate
    And an aggregate-keyed subscriber that finds only two of them relevant
    When the batch is folded
    Then the subscriber is dispatched once
    And it receives the last relevant event

  # A subscriber whose deduplication id varies per event (per-span embedded-eval
  # sync) — or which declares none at all — must see every event, so it is
  # dispatched per event as above. A subscriber keyed on the aggregate would be
  # squashed to a single queue job by the dedup anyway, so it is collapsed to one
  # dispatch instead of paying N serialize+gzip+blob round-trips to reach the same
  # state. See hot-trace-fold-amplification.feature.
  #
  # Separately, subscribers that read trace-level data derived from stored_spans
  # (alert triggers, scenario role metrics) would otherwise re-issue that
  # multi-MB read once per event. Sharing it across one fold version is what
  # keeps the recovery path from re-amplifying reads on the single-threaded
  # Redis/ClickHouse, while a fold that has advanced with newer spans still
  # re-reads (no stale data).
  @unit @coalescing @subscribers
  Scenario: Repeated trace-level derivations within one fold version read stored spans once
    Given several subscriber invocations derive trace data for the same trace at one fold version
    When they run within one coalesced batch
    Then the stored spans are read once, not once per invocation

  @unit @coalescing @subscribers
  Scenario: A derivation re-reads once the fold has advanced with new spans
    Given trace data already derived at one fold version
    When trace data is derived again after the fold advances with newer spans
    Then the stored spans are read again rather than serving the earlier result

  # The drain that coalesces a backed-up group is bounded by BOTH a count and a
  # byte budget — one shared mechanism in the GroupQueue (ADR-066, pillar 2).
  # Folds here are bounded by count (their events are small and uniform); the
  # byte bound matters for producer-side command coalescing, whose behaviour
  # (stop at the byte budget, a single oversized item on its own) is specced in
  # producer-append-coalescing.feature rather than duplicated here.
  @integration @coalescing @queue
  Scenario: A backed-up group is folded in a single batch call
    Given a group with ten queued events
    When the group is processed
    Then the events are delivered to the batch handler in one call
    And every event is processed exactly once

  @integration @coalescing @queue
  Scenario: Coalescing respects the configured max batch size
    Given a group with nine queued events and a max batch size of three
    When the group is processed
    Then no batch handed to the handler exceeds three events
    And every event is processed exactly once

  @integration @coalescing @queue
  Scenario: Coalescing is a no-op when disabled
    Given a group with five queued events and coalescing disabled
    When the group is processed
    Then each event is processed individually
    And the batch handler is never called

  # A fold's live jobs and its rebuild jobs share one group and one job name. A batch holding both
  # has no one handler, so each of its jobs would run alone.
  @integration @coalescing @queue
  Scenario: Jobs of different types in one group never share a batch
    Given a group holding jobs of two types under one job name
    When the group is processed
    Then every batch handed to the handler holds jobs of one type
    And every job is processed exactly once

  @integration @coalescing @queue
  Scenario: A failed coalesced batch re-stages its drained siblings
    Given a group whose first batch attempt fails
    When the group is retried
    Then every event is eventually processed and none are lost

  @integration @coalescing @pipeline
  Scenario: Coalesced folding produces the correct accumulated state through the pipeline
    Given many spans recorded for one trace in quick succession
    When the trace summary fold catches up
    Then the accumulated span count persisted in ClickHouse equals the number of spans recorded

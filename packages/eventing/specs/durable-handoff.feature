Feature: Durable hand-off from an append to its lanes
  As the operator of every reaction to an appended event
  I want a lane that fails to stage to be recorded and re-driven
  So that a projection, subscriber or process manager never silently misses an event

  After an append, each event is staged onto its fold, state projection, map,
  subscriber and process-manager inbox lanes. A lane that cannot be staged is
  recorded as one row per (lane, event) in the process store's outbox and
  re-driven from the event log with the outbox's backoff and dead letters.
  Nothing is added to the success path. See dev/docs/ARCHITECTURE.md §9.

  @unit
  Scenario: A successful hand-off writes nothing to the outbox
    Given a pipeline whose lanes all stage
    When an event is appended
    Then the hand-off outbox holds no row

  @unit
  Scenario: A subscriber that fails to stage is recorded and re-driven exactly once
    Given a subscriber whose first delivery throws
    When an event is appended
    Then the append succeeds
    And one hand-off row names the subscriber and the event
    When the hand-off outbox drains twice
    Then the subscriber has handled the event exactly once

  @unit
  Scenario: A process manager inbox that fails to stage is re-driven and commits once
    Given a process manager whose first inbox commit throws
    When an event is appended
    Then one hand-off row names the process manager's inbox
    When the hand-off outbox drains twice
    Then the process manager has evolved on the event exactly once

  @unit
  Scenario: A fold that missed an event is rebuilt and ends equal to a full replay
    Given a fold that folded the events either side of one it missed
    When the hand-off outbox drains
    Then the aggregate is rebuilt from its event log
    And the fold's state equals a full replay of the log

  @unit
  Scenario: A rebuild for old events reads the log from the aggregate's first event
    Given an aggregate a history command brought old events into
    When the rebuild of the aggregate runs with the time of its first and last event
    Then the history is read from the first event on
    And the stored state is looked for from the first event to the last, then everywhere

  @unit
  Scenario: A rebuild for a missed hand-off reads the log from the event it missed
    Given an aggregate whose first event is much older than the one its fold missed
    When the rebuild of the aggregate runs
    Then the history is read from the missed event on
    And no other read of the log is made to find the first one

  @unit
  Scenario: A rebuild leaves the stored row where it is filed
    Given a fold that names the fields its stored row is filed under
    When the rebuild of the aggregate runs
    Then the new state has those fields from the stored one, and the rest from the log

  @unit
  Scenario: A state projection that missed an event is rebuilt from the aggregate's log
    Given a state projection that applied the events either side of one it missed
    When the hand-off outbox drains
    Then the row holds every event and the newest cursor

  @unit
  Scenario: A state projection that missed a re-send under a held key rebuilds from the log's copy
    Given a state projection that applied an event under an idempotency key
    And it missed a re-send of that key under another id
    When the log's history read returns only the first copy of the key
    Then the rebuild folds the re-send in at its own position instead of retrying until its retries run out
    And the projection holds what the live lane would have written, the re-send's time included

  @unit
  Scenario: A fold that does not depend on event order rebuilds a page at a time
    Given a fold that does not depend on event order and can read its history in pages
    And an aggregate whose history spans many pages, including events after the missed one
    When the rebuild of the aggregate runs
    Then the rebuild reads the history one page at a time, never all of it at once
    And the fold's state equals a full replay of the log

  # event_log is ORDER BY (TenantId, AggregateType, AggregateId, IdempotencyKey).
  # Paged by EventTimestamp, every page re-read the whole aggregate to sort it.
  @unit
  Scenario: A paged history read seeks through the event log's sort key
    Given a fold that does not depend on event order and can read its history in pages
    When it reads the next page of an aggregate's history
    Then the page is ordered by idempotency key, with arrival time and id as tie-breaks
    And it resumes after the previous page's furthest key, which the primary index can seek to
    And the upper bound on arrival time only filters
    And the applied set it stores still holds the newest events by arrival

  # Ordered past the sort key, the LIMIT alone does not stop a page's read; its own last key does.
  @integration
  Scenario: A history page reads only its own events however long the history grows
    Given an aggregate's history in the ClickHouse event log, spread over several parts
    When its history grows fivefold
    Then reading one page of it takes about the same memory as before
    And paging through it still returns every event once, in page order

  @integration
  Scenario: A history page stays whole while events are stored during its read
    Given an aggregate's history in the ClickHouse event log
    When an event of the aggregate is stored while a page of its history is being read
    Then the page still holds as many events as were asked for
    And so the walk through the history does not end early

  @integration
  Scenario: A long aggregate rebuilds under a per-query memory cap, and a retry ends the same
    Given an order-insensitive fold whose aggregate has a long history in the ClickHouse event log
    And each ClickHouse read is capped well below what the whole history's payloads take
    When the fold rebuilds the aggregate for a missed hand-off, and the job then runs again
    Then both runs fold every event in the history once
    And the second run stores the same state and applied set as the first

  @unit
  Scenario: A paged rebuild retries a history that lags behind what the fold applied
    Given a fold that does not depend on event order and can read its history in pages
    And the fold already applied an event the log does not return yet
    When the rebuild of the aggregate runs
    Then the rebuild re-reads the history from its first page instead of folding the gap
    And once the log returns the event, the fold's state equals a full replay, nothing folded twice
    And if the log never returns it, the rebuild refuses the incomplete history and leaves the job to retry

  @unit
  Scenario: The rebuild job runs in the aggregate's own ordered lane
    Given a fold's queued lanes
    When a rebuild is requested for one aggregate
    Then its job shares the group of that aggregate's live fold jobs

  # Each rebuild reads the aggregate's whole history, so a backlog rebuilt one job at a time
  # reads it once per missed event.
  @unit
  Scenario: A backlog of missed events on one aggregate is rebuilt from one history read
    Given a fold's queued lanes and an aggregate with a long history
    And many of its events that were never staged on the fold's lane
    When the hand-off outbox drains and the queue then runs the rebuild jobs
    Then the aggregate's history is read once, not once per missed event
    And the fold's state equals a full replay of the log
    And the fold's subscriber has handled every missed event exactly once

  @unit
  Scenario: A fold that takes one event at a time rebuilds one missed event at a time
    Given a fold that opted out of coalescing
    When a rebuild is requested for several missed events of one aggregate
    Then each missed event is rebuilt by a job of its own

  @unit
  Scenario: Rebuilding for several missed events ends as rebuilding for each in turn
    Given a fold that missed several events of one aggregate
    When it is rebuilt once for all of them, whether or not the history read returns them yet
    Then its state and applied set equal those of one rebuild per missed event

  @unit
  Scenario: A missed event cannot hide a history that lags behind the fold's state
    Given a fold whose state holds an event the history read does not return yet
    And missed events both before and after that event
    When the fold is rebuilt once for all of them
    Then the rebuild refuses the incomplete history and leaves the jobs to retry

  @unit
  Scenario: A live event arriving during the rebuild is not lost
    Given a rebuild of a fold's aggregate
    When a live event's job runs after it, whether or not the rebuild read the event
    Then the fold holds that event exactly once

  @unit
  Scenario: A rebuild for a redelivered key folds the event log's copy, not the redelivery
    Given a fold that already applied an event under an idempotency key
    And the missed event carries the same key under another id
    When the rebuild reads a history that does not yet hold the key
    Then the rebuild retries instead of folding the redelivery
    And once the log returns its copy, the fold holds that copy and not the redelivery

  @unit
  Scenario: A keyed lane that does not accept redelivery cannot rebuild from one aggregate and retires dead
    Given a fold whose key spans aggregates
    And the fold does not accept a re-sent event
    When its missed hand-off is re-driven
    Then the row retires dead naming why it cannot rebuild

  @unit
  Scenario: A keyed lane that accepts redelivery gets the single event re-sent
    Given a fold whose key spans aggregates
    And the fold declares that applying an event twice leaves its state unchanged
    When its missed hand-off is re-driven
    Then the missed event is folded onto the live lane once
    And no rebuild of the aggregate is requested

  @unit
  Scenario: A keyed lane whose queue is not open yet keeps its hand-off for a retry
    Given a fold whose key spans aggregates and that accepts a re-sent event
    And this process has not opened the fold's queue yet
    When its missed hand-off is re-driven
    Then the row stays in the outbox to be retried
    And no rebuild of the aggregate is requested

  @unit
  Scenario: An unkeyed lane rebuilds its aggregate even when it accepts redelivery
    Given a fold keyed by its own aggregate that declares it accepts a re-sent event
    When its missed hand-off is re-driven
    Then a rebuild of the aggregate is requested
    And the single event is not re-sent onto the live lane

  @unit
  Scenario: A global lane missed while the registry is closed is re-driven once it routes
    Given a global map projection on a registry that is not routing
    When an event is appended
    Then one hand-off row names the global lane
    When the registry routes again and the hand-off outbox drains twice
    Then the global lane is staged with the event exactly once

  @unit
  Scenario: A failed hand-off the outbox cannot record is counted as lost
    Given a subscriber whose delivery throws
    And a hand-off outbox that refuses the write
    When an event is appended
    Then the append succeeds
    And the loss is counted as unrecorded

  # No tenant label: Prometheus holds no customer ids. ADR-202, amendment 2026-12-24.
  @unit
  Scenario Outline: A kept hand-off is counted by its lane and why it was refused
    Given a fold lane that cannot be staged because <refusal>
    When an event is appended and the hand-off outbox records it
    Then "es_handoff_total" counts the event as recorded for that lane, with reason "<reason>"

    Examples:
      | refusal                         | reason       |
      | the tenant's backlog is full    | backlog_full |
      | its drain finished on shutdown  | queue_closed |
      | it threw any other error        | error        |

  @unit
  Scenario: A refused batch of commands is counted once per command
    Given a batch of two commands the queue refuses
    When the hand-off outbox records the batch and drains
    Then "es_handoff_total" counts two recorded and two redriven

  @unit
  Scenario: A re-driven hand-off is counted by its lane
    Given a recorded hand-off
    When the hand-off outbox drains
    Then "es_handoff_total" counts it as redriven for that lane, with reason "none"

  # Counted as the history read starts, so a rebuild its job retries is counted again.
  @unit
  Scenario Outline: Every rebuild from an aggregate's history is counted by projection and reason
    Given a projection whose aggregate has a history in the event log
    When it is folded again from that history because of <cause>
    Then "es_projection_rebuild_total" counts one rebuild for that projection, with reason "<reason>"

    Examples:
      | cause                          | reason         |
      | a missed hand-off              | missed_handoff |
      | a store that holds no state    | store_miss     |
      | an event older than its state  | out_of_order   |
      | an erasure                     | erasure        |

  @unit
  Scenario: One rebuild for several missed events is counted once
    Given a backlog of missed events on one aggregate
    When the hand-off outbox drains and one rebuild covers them all
    Then "es_handoff_total" counts every missed event as recorded and as redriven
    And "es_projection_rebuild_total" counts one rebuild

  @unit
  Scenario: A rebuild that never reaches the history is not counted
    Given a projection store whose read fails
    When a missed hand-off asks for a rebuild
    Then "es_projection_rebuild_total" counts nothing

  @unit
  Scenario: A crash replay of a command without a declared key collapses onto the first append
    Given a command handler that declares no event key
    When the same queue job runs the command twice
    Then both appends key their events on the job id and position
    And the event log's key collapses the second append onto the first

  @unit
  Scenario: A command's declared event key survives the crash replay unchanged
    Given a command handler that declares its own event key
    When the same queue job runs the command twice
    Then both appends carry the handler's key

  @unit
  Scenario: A coalesced batch keys each command's events on its own job
    Given two commands coalesced into one batch
    When the batch runs
    Then each command's events are keyed on its own job id

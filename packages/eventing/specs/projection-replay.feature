Feature: Projection replay

  Operators can rebuild a projection's stored output from the event history
  without losing live events. While a replay is running, live processing for
  the affected aggregates is coordinated against a snapshot cutoff: history up
  to the cutoff is rebuilt by the replay, and anything newer is held back
  until the replay finishes, so the projection ends up consistent with both
  the historical events and the live stream.

  # Related ADRs: 015 (projection replay coordination)

  Background:
    Given a registered map projection "spanStorage" for aggregate type "trace"

  Scenario: Replaying a map projection rebuilds its records from history
    Given aggregates with existing event history
    When an operator starts a replay of the "spanStorage" projection
    Then live processing for the affected aggregates is paused
    And a cutoff is taken marking the last historical event covered by the replay
    And the projection's records are rewritten from the event history up to the cutoff
    And live processing resumes as soon as the batch's cutoff is recorded

  @integration
  Scenario: Live processing resumes before the batch's records are rebuilt
    Given a replay of the "spanStorage" projection is in progress
    When a batch finishes recording its cutoff markers
    Then the projection's live queue is unpaused before the batch's records are written
    And live events for the batch's aggregates are still skipped or deferred by the cutoff markers until the batch completes
    And live events for aggregates outside the batch process normally throughout

  @integration
  Scenario: The rebuild reads only the events the replayed projections consume
    Given the affected aggregates also carry events of a type no selected projection consumes
    When the replay loads a batch's history
    Then only events of the selected projections' types are read from the event history
    And the unconsumed events do not count towards the replay's processed total

  @unit
  Scenario: Live events at or before the cutoff are skipped during replay
    Given a replay of the "spanStorage" projection is in progress
    When a live event arrives that is at or before the replay cutoff
    Then the live handler defers it while the replay is writing its aggregate
    And once the replay has written the aggregate the event is skipped, the replay having produced its record
    And a replay that finishes between the marker reads and the lease read still gets the event skipped
    And if the replay fails instead, the event is processed live

  @unit
  Scenario: A killed replay stops holding live folds back once its lease lapses
    Given a replay recorded cutoff markers for a batch and was then killed
    When its lease on the projection lapses
    Then live events of the batch's unfinished aggregates are processed live, not deferred
    And the step's next run replays those unfinished aggregates again

  @unit
  Scenario: A later replay never revives a dead run's cutoffs
    Given a replay of one tenant was killed, leaving cutoff markers on the projection
    When a replay of another tenant runs on the same projection
    Then each cutoff names the run that wrote it and counts only while that run's own lease holds
    And the dead run's cutoffs stop deferring once its lease lapsed, whatever the other run does

  @unit
  Scenario: A replay whose lease lapsed never starts another write
    Given a running replay whose lease lapsed, even if only for a while
    When the replay reaches a write that has not started
    Then the lease is extended right before each store call and a lapsed lease is never revived
    And the batch stops before writing, its markers are cleared and later batches stop too
    And while the replay reads, its lease is renewed in the background so a long read keeps it
    And a store call that started under the lease must finish within the lease's 120 seconds
    And one that stalls past them can land over live folds; ClickHouse fold tables keep the newest row by version
    And the fold cache keeps a live fold's row that landed meanwhile, never the replay's older state

  @unit
  Scenario: A replay deferral goes back to the queue without spending an attempt
    Given a replay of a projection is writing an aggregate
    When a live job for that aggregate is deferred by the replay markers
    Then the job is handed back to the queue rather than failed
    And for the queue's 30-minute hand-back window, waiting out the replay uses none of its retries

  Scenario: Live events after the cutoff are deferred until the replay completes
    Given a replay of the "spanStorage" projection is in progress
    When a live event arrives that is after the replay cutoff
    Then the event is not processed immediately
    And it is retried until the replay for its aggregate completes
    And it is then processed normally

  Scenario: Resuming an interrupted replay skips completed aggregates
    Given a replay of the "spanStorage" projection was interrupted partway through
    And some aggregates were already fully replayed
    When the operator resumes the replay
    Then aggregates that already completed are not replayed again
    And the remaining aggregates are replayed to completion

  @integration
  Scenario: A full rebuild replays aggregates an interrupted run had completed
    Given a replay of a projection was interrupted after completing some aggregates
    And the projection's stored records were then emptied
    When the operator starts a full rebuild of that projection
    Then the aggregates the interrupted run had completed are replayed again
    And their records are restored from the event history

  Scenario: Replaying fold and map projections together
    Given a registered fold projection "traceSummary" for aggregate type "trace"
    When an operator starts a replay covering both "traceSummary" and "spanStorage"
    Then each projection's output is rebuilt from the same event history
    And the batch's event history is loaded once, not once per projection
    And live events for the affected aggregates are skipped or deferred for both projections
    And live processing for both projections resumes as soon as each batch is replayed

  @integration
  Scenario: State projections replay in the same run as fold and map projections
    Given a registered operational state projection
    When an operator starts a replay covering fold, map, and state projections
    Then the state projection is rebuilt in its own paused lane
    And the fold and map projections are rebuilt together through the shared batch engine
    And no projection's history is loaded once per projection

  @integration
  Scenario: Only the batch being replayed pauses live processing
    Given a replay of the "spanStorage" projection spanning multiple batches
    When the replay works through its batches
    Then live processing is paused only while a batch is being replayed
    And live processing resumes between batches
    And live processing is never paused for the whole run at once

  Scenario: A batch failure resumes live processing
    Given a replay of the "spanStorage" projection is in progress
    When a batch fails partway through
    Then the replay stops and reports the failure
    And live processing for the affected projections resumes
    And live events for the failed batch's aggregates are processed normally right away

  Scenario: Rebuilt records are written in bulk
    Given aggregates with existing event history across many traces
    When the replay rebuilds the "spanStorage" projection
    Then rebuilt records land in large batched writes per tenant
    And the rebuild does not wait on one write per trace

  Scenario: A long replay keeps reporting progress until it finishes
    Given a replay is running for longer than its coordination lock's initial lifetime
    When the run continues past that lifetime
    Then progress and cancellation keep working for the whole run
    And this holds even when a single batch takes longer than that lifetime

  # The event source reads through the routed ClickHouse member itself (Alex, 2026-09-28): each
  # statement names its tenant and the member places it on that tenant's server, with no adapter
  # between them. A read spanning every tenant names none, which the member reads on the shared
  # server; it is then asked of each private server too, by an organization or placement on it.
  @unit
  Scenario: A replay batch reads its events streamed rather than held whole
    Given a batch whose events the server sends in several parts
    When the replay applies the batch
    Then each part is applied as it arrives, in order
    And the read names the batch's tenant

  @unit
  Scenario: A replay across every tenant discovers on the shared server, as main did
    Given a replay asked for every tenant
    When it discovers the affected aggregates
    Then the discovery names no tenant and states why
    And a replay asked for one tenant names that tenant

  @integration
  Scenario: A replay across every tenant finds the tenants of a placement's database
    Given a tenant with events on the shared server and another with events on a placement's database
    When a replay lists its tenants, discovers its aggregates and counts their events
    Then both tenants are listed, with the aggregates and the events of both servers
    And an organization that moved is read on the server that serves it, never from the copy it left

  @integration
  Scenario: A replay counts no event of another tenant's aggregate of the same name
    Given two tenants with an aggregate of the same type and id, and only one has an event since then
    When a replay counts the events of every tenant since then
    Then it counts the events of that tenant's aggregate alone

  @unit
  Scenario: A replay counts each tenant's events once where two routes store them
    Given a private route to the database the shared server's route names
    When a replay counts the events of every tenant
    Then the events of each tenant are counted once

  @unit
  Scenario: A replay across every tenant asks each server once
    Given two private routes to one server
    When a replay lists its tenants
    Then the shared server is asked once and the private server once

  @unit
  Scenario: A replay asks the server that a switch brought while it read
    Given a replay that lists its tenants
    When a tenant switches to a server that had no route before
    Then the replay asks again, that server too, and lists the tenant

  @unit
  Scenario: A process with no private route sends each replay listing once
    Given a process with no private route
    When a replay lists its tenants, discovers its aggregates and counts their events
    Then each is one statement that names no organization

  @unit
  Scenario: A server that does not answer fails the replay's listing
    Given a private server that does not answer
    When a replay lists its tenants
    Then the listing fails, so the replay is not recorded as complete

  @unit
  Scenario: A replay fails where a tenant's server cannot be reached
    Given a process with a private server, and a tenant on another one it has no route to
    When a replay lists its tenants
    Then the listing fails and names the tenant, so the replay is not recorded as complete

  @unit
  Scenario: An install with only private servers lists its replay's tenants
    Given an install with no shared server and one private server
    When a replay lists its tenants
    Then the private server's tenants are listed

  @unit
  Scenario: A rebuilt table is optimized on each touched tenant's own server
    Given a replay that rebuilt rows for a tenant
    When the rebuilt table is optimized
    Then the statement names that tenant

  @unit
  Scenario: Replay's bounds read over a batch's aggregates is a declared full scan
    Given a replay batch of aggregates
    When it reads the occurred-at bounds its later reads prune by
    Then that read is declared a full scan, since it must see every partition

  @unit
  Scenario: A replay drain asks the queue for a tenant's claimed groups instead of walking Redis
    Given a map or state projection whose batch covers a tenant with one group still claimed
    When the batch waits for work already admitted to the paused lane
    Then it asks the queue for that tenant's claimed groups under the projection's prefix
    And it waits until the group is no longer listed
    And it sends no SCAN to Redis (ADR-092)

  @integration
  Scenario: A replay drain on real Redis waits for a group the queue claimed
    Given the event-sourcing queue has claimed a state projection's group for a tenant on a real Redis
    When a replay batch for that tenant waits for admitted work
    Then it keeps waiting while the group is claimed
    And it finishes once the queue completes the group

  @unit
  Scenario: A replay drain refuses an index that is not ready
    Given the queue's claimed-groups index is not ready, because older workers still serve or the backfill has not finished
    When a map or state batch waits for admitted work
    Then the batch fails with the error code "replay_claims_index_not_ready"
    And it never reports the lane drained

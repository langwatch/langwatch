@unit
Feature: Fold projections read back their own state
  A fold projection keeps its aggregate's state in a durable store fronted by a
  cache. When the cache is cold it recovers the state from the store — never by
  replaying the aggregate's history from the event log. Replaying the whole
  history on the hot path is what let one large aggregate overwhelm the shared
  store and stall every writer sharing it; a fold recovers from its own last
  committed state instead. (ADR-066, pillar 1.)

  This promise is universal: it holds for every fold, including the ones whose
  stored row keeps only a slimmed, query-shaped summary. Such a fold still
  recovers its full working state from its own row — never from the event log.

  The promise is about state the fold stored in the shape it stores today. When
  a fold changes that shape, everything it committed beforehand records less
  than it now needs, and the parts that were never recorded are indistinguishable
  from parts that were recorded as empty. A fold does not guess: it treats such a
  state as absent and rebuilds that one aggregate from its history, once, after
  which the aggregate is stored in the current shape and recovers from itself
  like every other. The rebuild reaches only aggregates left over from before the
  change, and stops happening at all once they have aged out.

  Background:
    Given a fold projection whose state is persisted after every batch

  Scenario: a cold cache recovers state from the store, not the event log
    Given an aggregate whose state was already committed
    And its cached state has expired
    When the next event for that aggregate arrives
    Then the fold recovers the committed state from its own store
    And it does not replay the aggregate's history from the event log

  Scenario: a brand-new aggregate starts from an empty state
    Given an aggregate that has never been folded
    When its first event arrives
    Then the fold starts from an empty state and applies the event
    And it does not read the event log

  # A fold that rebuilds on a miss cannot tell a new aggregate from a saved state the
  # answering replica has not caught up with yet. It asks the event log first, with two
  # existence checks that read no events, and replays only when waiting did not help.

  Scenario: a missed state on a new aggregate folds from empty without replaying the log
    Given a fold that rebuilds its state from the event log when the store misses
    And an aggregate whose log shows the delivered event and nothing before it
    When the store misses its state
    Then the fold starts from an empty state and applies the event
    And it does not replay the aggregate's history from the event log

  Scenario: a missed state the event log says exists is waited for before it is replayed
    Given a fold that rebuilds its state from the event log when the store misses
    And an aggregate whose log shows events before the delivered one
    When the store misses its state
    Then the job goes back to the queue for a jittered wait of a few seconds
    And nothing is written and the history is not replayed

  Scenario: a log that lags behind the delivered event is waited for too
    Given a fold that rebuilds its state from the event log when the store misses
    And an aggregate whose log does not show the delivered event yet
    When the store misses its state
    Then the job goes back to the queue for a jittered wait rather than calling the aggregate new

  Scenario: a missed state that stays missing is rebuilt after the bounded wait
    Given a fold that rebuilds its state from the event log when the store misses
    And an aggregate whose log shows events before the delivered one
    And the job has already waited twice for its state
    When the store misses its state again
    Then the fold rebuilds the aggregate's state from the event log

  Scenario: an undecodable state is still rebuilt at once
    Given a fold that rebuilds its state from the event log when the store misses
    And a committed row the store finds but refuses because it was written under an older shape
    When the next event for that aggregate arrives
    Then the fold rebuilds the aggregate's state from the event log without waiting

  Scenario: a coalesced batch takes the same path as a single event
    Given a fold that rebuilds its state from the event log when the store misses
    When a batch of events misses its state
    Then the log is asked about the batch's latest event, not counting the batch's other events as earlier
    And the batch folds from empty, waits whole or rebuilds exactly as a single event would

  Scenario: an out-of-order event is folded in place, not replayed
    Given a fold that declares how out-of-order events fold into its state
    And an aggregate whose events can arrive out of their business-time order
    When an event arrives older than one already folded
    Then the fold applies it to the current state under its declared ordering contract
    And it does not replay the aggregate's history to reorder

  Scenario: recovered state preserves the fold's internal bookkeeping
    Given an aggregate whose fold tracks de-duplication and running context beyond what its summary row shows
    When the state is recovered from the store after a cold cache
    Then a subsequent contribution does not double-count
    And derived measures that depend on prior context stay correct

  Scenario: a fold whose stored row is a slimmed analytics summary still recovers its working state
    Given a fold whose stored row keeps only the columns an analytics query needs
    And whose working state tracks more than those columns show
    When its cached state has expired and the next event for the aggregate arrives
    Then the fold recovers its full working state from its own stored row
    And a late dimension-only signal still lands on the recovered state
    And it does not replay the aggregate's history from the event log

  Scenario: a stored state written under the fold's current shape is read straight back
    Given an aggregate whose committed state was written by the fold as it stands today
    And its cached state has expired
    When the next event for that aggregate arrives
    Then the fold recovers the committed state from its own store
    And it does not replay the aggregate's history from the event log

  Scenario: a stored state written under an older shape is rebuilt rather than trusted
    Given a fold that has since changed the shape of the state it stores
    And an aggregate whose committed state was written under the older shape
    When the next event for that aggregate arrives
    Then the fold treats the older state as absent rather than reading it back
    And it rebuilds that aggregate's state from the event log
    And the bookkeeping the older shape never recorded is recovered

  Scenario: a state that cannot be read back is never quietly replaced by a partial one
    Given a fold that has since changed the shape of the state it stores
    And an aggregate whose committed state was written under the older shape
    And the fold has no way to rebuild that aggregate from the event log
    When the next event for that aggregate arrives
    Then the fold reports the failure rather than starting from an empty state
    And the committed state is left as it is

  Scenario: rebuilding an aggregate once retires it from rebuilding again
    Given an aggregate whose state was rebuilt because it had been stored under an older shape
    When a further event for that aggregate arrives
    Then the fold recovers the rebuilt state from its own store
    And it does not replay the aggregate's history from the event log

  Scenario: a user-visible name survives a late unrelated contribution
    Given an aggregate whose name was set deliberately by a person
    And whose committed state predates the fold recording that the name was set by a person
    When a late contribution that would otherwise supply a name arrives
    Then the name the person set is preserved

  Scenario: a total recomputed from its recorded parts is not collapsed by the next part
    Given an aggregate whose totals are recomputed whole from every part recorded against it
    And whose committed state predates the fold recording those parts
    When a further part for that aggregate arrives
    Then the totals still account for every part recorded before it

  Scenario: a sequence keeps the order things happened in rather than the order they arrived
    Given an aggregate whose recorded sequence is kept in the order things actually happened
    And whose committed state predates the fold recording when each entry happened
    When a further entry arrives later than an entry that happened after it
    Then the sequence still reflects the order things happened in

  Scenario: a signal with nothing else to store is not lost to a cold cache
    Given an aggregate whose only signal so far is a classification a person or job attached to it
    And the fold has no summary worth committing for it yet
    When its cached state is lost and a later event arrives
    Then that classification is still part of the aggregate's state

  @unit
  Scenario: a fold whose last copy wins folds the newest copy sent under one key
    Given a fold that declares its last copy wins
    When two events carrying one idempotency key arrive in one batch or one after the other
    Then a batch folds both in the order the log accepted them, so the newest has the last word
    And events that arrive one after the other are folded as they arrive
    And a fold that declares nothing keeps the first

  @unit
  Scenario: an event applied again is remembered by its latest delivery
    Given a fold that remembers a limited number of the events it applied last
    When an event is applied again after others and the oldest are forgotten
    Then the event applied again is still remembered

  @unit
  Scenario: a rebuild folds the same copies as the live fold did
    Given two events carrying one idempotency key in the event log
    When an aggregate is rebuilt from the log
    Then a fold whose last copy wins folds both in the order the log accepted them
    And a fold that declares nothing keeps the first

  Scenario: a redelivered batch after a committed write does not double-count
    Given a fold that persists its applied-event set durably next to its state
    And an aggregate whose committed state already contains a delivered batch
    And the cache entry recording that batch was lost
    When the same batch is delivered again
    Then the fold recognises every event as already applied
    And the stored state is unchanged

  # The cache is what gives a fold back its own last write, so a cache that
  # cannot be read is the one moment the durable read may be behind. We answer
  # from the durable store anyway, because refusing to fold while the cache is
  # unwell would turn a cache outage into a processing outage. The trade is
  # deliberate and it is counted, so it can be seen rather than assumed.
  Scenario: an unreadable fold cache is answered from the durable store, and counted apart from a miss
    Given a fold whose cache read fails rather than reporting no entry
    When the next event for that aggregate is folded
    Then the fold continues from the durable store rather than failing the delivery
    And the fallback is counted as its own outcome rather than as a cache miss

  # A rejected cache write is the quietest of the three ways a cache answer can
  # mean something other than an expiry: no entry is ever created, so the next
  # read reports nothing and looks exactly like a settled aggregate. The write
  # is where it can still be seen, so that is where it is counted.
  Scenario: a rejected fold cache write is counted where it happens, not where it shows
    Given a fold whose durable write succeeded but whose cache write was rejected
    When that aggregate is read back
    Then the rejected write is counted against the cache's write errors
    And the read reports a plain cache miss, which no expiry preceded

  # The entry of the state before is still there when its replacement is rejected. The fold keeps
  # it: it records which events it holds, and the durable row may not.
  Scenario: a reader outside the fold is not given a state older than the row
    Given a fold cached a state, and a newer state was stored whose cache write was rejected
    When a reader outside the fold asks the same process for the cached state
    Then it is told that nothing is cached, so it asks the durable store
    And it is given the cached state again after the next write that reaches the cache, or a replay

  # Completing the job would let the next batch continue from the older entry, without this batch.
  Scenario: a batch folded on a cached state runs again when its cache write is rejected
    Given a fold cached a state
    When a batch folded on that state is stored and its cache write is rejected
    Then the job fails, and the older entry is kept for as long as the job may wait to run again
    And the batch runs again from that entry, and each event is counted once
    And the next batch is counted on top of it

  Scenario: a rebuild runs again when its cache write is rejected
    Given a fold cached a state, and an event whose hand-off was missed
    When the rebuild for that event is stored and its cache write is rejected
    Then the job fails, and the rebuild runs again
    And the next batch is counted on top of it

  # The older entry may be there although the read failed; the durable row was folded on instead.
  Scenario: a batch runs again when both its cache read and its cache write are rejected
    Given a fold cached a state
    When a batch's cache read fails and its cache write is rejected
    Then the job fails if the older entry is still there, and completes if it is not

  # Without an answer nothing says that an entry is there to run again from.
  Scenario: a batch whose cache read, write and expiry are all rejected completes
    Given a fold cached a state
    When a batch's cache read fails, its cache write is rejected, and so is keeping the older entry
    Then the job completes, and the durable row holds the batch

  Scenario: an older entry that cannot be kept long enough is waited out
    Given a fold cached a state that expires before the batch would run again
    When the batch's cache write is rejected, and so is keeping the older entry longer
    Then the job completes once that entry is gone, and the next batch continues from the durable row

  Scenario: a batch partly applied by a lost claim is counted once, however often it runs again
    Given a batch of which one event was stored before its claim was lost
    When the claim comes back as a first delivery, its cached state is stored, and it is delivered again
    Then each event is counted once

  Scenario: a rejected fold cache write with no older entry completes the job
    Given a batch folded on a state that did not come from the cache, or whose entry has expired since
    When its cache write is rejected
    Then the job completes, and the next batch continues from the durable row

  Scenario: a rejected fold cache write keeps a state that only the cache holds
    Given a fold cached a state that its durable store declines to write, such as a trace with no span
    When the cache write of a later state is rejected
    Then the job fails, and runs again from the state the cache still holds

  Scenario: a long refusal does not use up the runs of a fold's batch
    Given a Redis that refuses writes for 30 minutes
    When a batch keeps failing because its cached state is refused
    Then each failure asks for a wait of at least 30 seconds, which the queue's longer budget covers

  Scenario: the event log is read only for a deliberate rebuild
    Given a projection whose logic version has changed
    When an operator replays the projection
    Then the fold rebuilds from the event log
    But live delivery never reads the event log to fold

  # For a fold to treat a missing row as proof that nothing was committed, the
  # store must never decline to write a state it was handed. Otherwise absence
  # means either "new" or "declined" and proves neither. So a state with only a
  # dimension still gets a row; readers that want only aggregates carrying real
  # signal filter on what the row records rather than on whether it exists. A
  # state no event reached is the initial state, so its missing row loses nothing.
  #
  # This binds the folds whose row is the only durable home of their working
  # state, which is what makes a declined write a lost classification. A fold
  # that still declines one is making the narrower claim that what it declines
  # holds nothing it would ever need back, and it reads its own absence as
  # proof of that and nothing more.

  Scenario: absence is authoritative because nothing is ever gated out
    Given a fold whose row is the only durable home of its working state
    And an aggregate whose only signal so far is a dimension attached to it
    When the fold commits that state
    Then a row is written for it, flagged as carrying no signal of its own
    And a reader asking for aggregates with real signal does not see it
    And a missing row therefore proves the aggregate was never committed

  Scenario: an evaluation fold writes no row for a state no event reached
    Given an evaluation fold, whose events each name the evaluation
    And an aggregate whose only events are ones the fold does not apply
    When a replay commits its state
    Then no row is written, since the state is still the initial one
    And a missing row still proves that nothing was committed for the aggregate

  Scenario: the redelivery watermark survives the write path
    Given a fold that persists its applied-event set durably next to its state
    When it commits a state after folding a batch
    Then the applied-event set is stored alongside the row, not only in the cache

  Scenario: the watermark round-trips through the read-back
    Given a committed state whose applied-event set was stored with it
    When the fold reads that state back from its store
    Then it recovers the same applied-event set it committed

  Scenario: the watermark survives the eval write path too
    Given an evaluation fold that persists its applied-event set next to its state
    When it commits a state after folding a batch
    Then the applied-event set is stored alongside the row exactly as the trace fold's is

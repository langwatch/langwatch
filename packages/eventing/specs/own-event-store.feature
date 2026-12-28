# WHY THIS EXISTS
#
# A module whose service appends its own facts (identity's SSO connection and
# join-request ledgers) or reads its own aggregate's history (identity's
# connection history, scim's sync activity) held the whole EventSourcing
# runtime as a member to do it: `getEventStore()` answers a store over every
# aggregate in the process, and `getPipeline(name)` reaches any pipeline.
#
# Ruled 2026-10-05 (Alex, "Own event store"): eventing hands each module its own
# append-only event store for its own streams, so no module needs the shared
# runtime as a member. The store is handed to the pipeline's eventing
# declaration beside `priorEvents`, bound to the aggregate its definition
# declares, and it can append to or read that aggregate and nothing else.

@event-sourcing
Feature: A pipeline's own event store
  As a module whose pipeline appends to and reads its own aggregate's streams
  I want eventing to hand me a store for those streams alone
  So that I never hold the shared event-sourcing runtime, and cannot append to
  an aggregate I do not own

  Rule: A pipeline appends to and reads only its own aggregate

    @unit
    Scenario: A pipeline appends events to its own aggregate and reads them back
      Given a pipeline's own event store, bound to the aggregate its definition declares
      When it appends two events for one of its aggregates
      Then reading that aggregate answers both events, oldest first

    @unit
    Scenario: A read answers only the events the reader accepts
      Given a pipeline's own aggregate holding events of two types
      When it reads that aggregate accepting one type
      Then only the events of that type are answered

    @unit
    Scenario: A read never answers another aggregate type's stream
      Given another aggregate type holds events under the same tenant and aggregate id
      When the pipeline reads its own aggregate
      Then none of the other aggregate type's events are answered

    @unit
    Scenario: An append of another aggregate type's event is refused
      Given a pipeline's own event store
      When it appends an event of an aggregate type its definition does not declare
      Then the append is refused, naming the pipeline and the refused aggregate type
      And nothing is written to the event log

  Rule: A pipeline reads many of its own aggregates in one read

    @unit
    Scenario: One read answers many of a pipeline's own aggregates, each oldest first
      Given a pipeline's own aggregates under two tenants, each holding events
      And one asked aggregate that holds none
      When it reads all of them in one read
      Then the event log is read once
      And each aggregate answers its own accepted events, oldest first, in the order asked
      And the aggregate that holds none answers no events

    @unit
    Scenario: A read of many aggregates answers no stream it was not asked for
      Given another aggregate type, and another tenant, each hold a stream under an asked aggregate id
      When the pipeline reads its asked aggregates in one read
      Then none of those other streams' events are answered

    @unit
    Scenario: A read of many aggregates asks the event log by tenant set first
      Given the event log is ClickHouse
      When many aggregates are read in one read
      Then the one query filters TenantId by the asked tenant set first, then the aggregate type and ids
      And it declares that tenant set, so the server holding them answers it

  Rule: A pipeline erases only its own aggregates' events

    # A GDPR erasure (ADR-217) deletes an owner's own event_log content, through the framework.
    @unit
    Scenario: A pipeline erases the events of its own named aggregates
      Given a pipeline's own aggregates, one named for erasure and one not
      And another aggregate type holds a stream under the named aggregate id
      When the pipeline erases the named aggregate
      Then the named aggregate answers no events
      And the other aggregate and the other aggregate type's stream keep theirs
      And erasing it again erases nothing and does not fail

    @unit
    Scenario: An erase over an event log that cannot erase is refused by name
      Given a pipeline's own event store over an event log that does not erase
      When it erases one of its aggregates
      Then the erase is refused, naming the pipeline and the operation

    @unit
    Scenario: An erase on ClickHouse deletes through the event-log erasure
      Given the event log is ClickHouse
      When a pipeline erases its own aggregates
      Then the event log and its id index are deleted for that tenant, aggregate type and ids alone

    # An aggregate that outlives an erased trace keeps its other events (ADR-217 §12).
    @unit
    Scenario: An erase scoped to traces deletes only the events naming them
      Given a pipeline's own aggregate holding events of an erased trace and of a kept trace
      When the pipeline erases that aggregate's events of the erased trace at their payload path
      Then the aggregate keeps the kept trace's events and the events naming no trace
      And erasing them again erases nothing and does not fail

    @unit
    Scenario: An erase naming a trace path without trace ids is refused
      When a pipeline erases its own aggregate naming only one of the payload path and the trace ids
      Then the erase is refused before the event log is touched

    # An event that holds a trace's content without naming it is found by its owner, then erased by id.
    @unit
    Scenario: An erase scoped to event ids deletes only those events
      Given a pipeline's own aggregate holding two events
      When the pipeline erases that aggregate's events naming one of their ids
      Then only the other event is left
      And an erase naming no event ids erases nothing
      And an erase naming both event ids and traces is refused

    @integration
    Scenario: The event-log erasure by event id deletes only those events on ClickHouse
      Given two aggregates and another aggregate type hold events
      When the event-log erasure deletes named event ids of one aggregate
      Then only that aggregate's named events are gone

    @integration
    Scenario: The event log answers which idempotency keys it holds
      Given an aggregate that holds one key twice, and the same key on another type and another tenant
      When a command asks for that key and for one that is not there
      Then the key is answered with both occurred times of that aggregate alone

    @integration
    Scenario: A question of many idempotency keys is asked in parts
      Given an event log that holds two keys
      When a command asks for more keys than ClickHouse takes in one query parameter
      Then both stored keys are answered

    @unit
    Scenario: A trace-scoped erase on ClickHouse deletes through the event-log trace erasure
      Given the event log is ClickHouse
      When a pipeline erases its own aggregates' events of named traces
      Then only event_log rows of that tenant, aggregate type and ids naming those traces are deleted
      And the id index is left, since it holds no payload

    @integration
    Scenario: The event-log trace erasure deletes only the matching events on ClickHouse
      Given an aggregate holding events of an erased trace, of a kept trace and of none
      And another aggregate, another aggregate type and another tenant naming the erased trace
      When the event-log erasure deletes the aggregate's events of the erased trace
      Then only that aggregate's events naming the erased trace at the path are gone

  Rule: A pipeline finds its own aggregates by the traces their events name

    # An owner that keeps no row naming the trace finds its aggregates in the event log (ADR-217 §12).
    @unit
    Scenario: A pipeline finds its own aggregates whose events name a trace
      Given a pipeline's own aggregates, one holding two events of the trace and one of another trace
      And another aggregate type and another tenant hold events naming the trace
      When the pipeline finds its aggregates of the trace at its payload path
      Then only its own aggregate holding the trace's events is answered, once

    @integration
    Scenario: A find by trace also finds an event that names the trace in a list
      Given a pipeline's own aggregates, whose events name their traces as a list
      When the pipeline finds its aggregates of one of those traces at the list's payload path
      Then the aggregates whose list holds the trace are answered, and no other

    @unit
    Scenario: A find by trace over an event log that cannot look one up is refused by name
      Given a pipeline's own event store over an event log that finds no aggregates by trace
      When it finds its aggregates of a trace
      Then the find is refused, naming the pipeline and the operation

    @integration
    Scenario: A find by trace on ClickHouse starts at the tenant's earliest event of that type
      Given the event log is ClickHouse, holding events of the trace with and without an occurred time
      And its id index holds the tenant's earliest occurred time for the aggregate type
      When a pipeline finds its aggregates of the trace
      Then both aggregates are answered
      And the read starts at that earliest time, keeping the events with no occurred time

    @integration
    Scenario: A find by trace on ClickHouse reads no event received before the caller's floor
      Given the event log is ClickHouse, holding events of the trace received before and after a time
      When a pipeline finds its aggregates of the trace received from that time on
      Then the aggregates with an event received since are answered, even one whose occurred time is older
      And the aggregates whose events were all received before it are not
      And a floor that is absent, 0 or before every event narrows nothing

  Rule: A pipeline rebuilds its own aggregates' fold rows after an erase

    # An erase by trace leaves a fold row folded from events that are gone (ADR-217 §12).
    @integration
    Scenario: A rebuild refolds an aggregate from the events left after an erase
      Given a pipeline whose fold row and fold cache hold an aggregate folded from three events
      And an erase took one of its events
      When the pipeline rebuilds that aggregate
      Then the rebuild runs as a job in the aggregate's own queue slot and returns once it ran
      And the old fold row and cache entry are deleted before the new state is written
      And the fold row and the fold cache hold the state folded from the two events left

    # The replica that answers the read can be behind the one that reported the erase done.
    @integration
    Scenario: A rebuild leaves out events whose delete the server has not finished
      Given a ClickHouse that still holds the erased events in its parts
      When the history a rebuild folds is read
      Then it holds only the events the erase leaves, while any other read still answers them all

    # That replica may not know of the delete yet, and then it has nothing to apply.
    @integration
    Scenario: A rebuild leaves out the erased events its history read still returns
      Given an erase that named one event by its trace and one by its ID
      When the aggregate is rebuilt from a history that still holds both
      Then its fold row holds neither

    @unit
    Scenario: Only a rebuild after an erase asks for a history without the deleted events
      Given a fold with history in the event log
      When it is rebuilt after an erase, and refolded for a late event
      Then only the rebuild asks the log to leave out what an unfinished delete names

    # The old row still stands while its delete runs, and a live fold would build on it.
    @integration
    Scenario: An event stored while the rebuild waits for its delete folds after it
      Given a rebuild whose delete of the old fold row still runs
      When a new event of that aggregate is stored
      Then no state that holds the erased event is stored after the rebuild began
      And the fold row ends with the events left and the new one

    @integration
    Scenario: A rebuild queued without an erasure's ID keeps one ID across its deliveries
      Given a rebuild job that names no erasure and whose delete still runs on its first delivery
      When it is delivered again
      Then both deliveries ask for the delete under the same ID

    @integration
    Scenario: A rebuild of an aggregate with no events left deletes its fold row
      Given a pipeline whose fold row and fold cache hold an aggregate
      And an erase took all of its events
      When the pipeline rebuilds that aggregate
      Then the fold row and the fold cache entry are deleted

    @unit
    Scenario: A rebuild with no events left over a store that cannot delete is refused by name
      Given a fold whose store cannot delete
      And an aggregate of that fold with no events left
      When the aggregate is refolded
      Then the refold is refused, naming the fold

    @unit
    Scenario: A rebuild in a process whose eventing cannot refold is refused by name
      Given a pipeline's own event store in a process whose eventing does not refold
      When it rebuilds one of its aggregates
      Then the rebuild is refused, naming the pipeline and the operation

  Rule: The store refuses by name rather than pretending

    @unit
    Scenario: A store used before its pipeline is built refuses by name
      Given a pipeline's own event store whose definition has not been built
      When it appends or reads
      Then each is refused, naming the pipeline and the operation

    @unit
    Scenario: A store in a process holding no event log refuses by name
      Given a pipeline's own event store in a process whose eventing opened no event log
      When it appends or reads
      Then each is refused, naming the pipeline and the operation

    @unit
    Scenario: A producer-only process keeps the producer's refusal
      Given a pipeline's own event store over a producer-only process's event log
      When it appends or reads
      Then each is refused, naming the process and the operation
      # Unchanged from the shared runtime's store: the api produces and holds no event log.

  Rule: The store reaches the runtime's own log

    @unit
    Scenario: An append lands in the event log its runtime folds from
      Given a runtime with an event store and a pipeline registered on it
      When the pipeline's own event store appends events for one of its aggregates
      Then the runtime's event store holds those events under the pipeline's aggregate type

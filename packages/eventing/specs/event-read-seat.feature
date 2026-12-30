# WHY THIS EXISTS
#
# The api serves trace reads whose large fields were offloaded into the event
# log, so it has to answer one event by id. Its event store seat refuses every
# read by design (producer-only-event-store.feature), and that rule stands
# (Q209, 2026-10-06). So the single-event read is a separate, narrow seat
# beside the store: one event, inside its tenant's aggregate stream, inside
# a seven-day window around the time its KSUID carries, falling back to the
# stream when the event's own time drifted further (specs/clickhouse/id-index-reads.feature).

@event-sourcing
Feature: One event is read by id through a narrow seat beside the event store
  As a LangWatch process that serves reads but appends nothing
  I want to read one event of a tenant's stream by its id
  So that an offloaded value can be recalled without the process owning an event log

  Rule: The seat answers one event of one tenant's stream, inside the window

    @unit
    Scenario: An event inside the window is answered
      Given an event whose recorded time is within seven days of the time its id carries
      When the seat is asked for that event by tenant, stream and id
      Then that event is answered, with its data

    @unit
    Scenario: An event with no recorded time is always answered
      Given an event stored with no occurred time
      When the seat is asked for that event
      Then that event is answered, because the window can never hide a present row

    @unit
    Scenario: An id that carries no time is read without a window
      Given an event whose id is not a KSUID
      When the seat is asked for that event
      Then that event is answered without a time bound on the read

    @unit
    Scenario: Another tenant's event is never answered
      Given an event in one tenant's stream
      When another tenant asks the seat for it by the same stream and id
      Then the read fails as not found

    @unit
    Scenario: A read without an event id or stream is refused
      When the seat is asked for an event with an empty id or an empty aggregate id
      Then the read is refused as invalid before anything is queried

    @unit
    Scenario: The event log read is bounded to seven days either side of the id's time
      Given the seat composed over the ClickHouse event log
      When it is asked for an event whose id is a KSUID
      Then the statement names the tenant first and the whole stream key
      And it keeps rows with no occurred time and rows within seven days either side of the id's time

  Rule: The seat answers one aggregate's stream for identity's history panels (WEB-9103)

    @unit
    Scenario: One aggregate's stream is answered whole, whatever its age
      Given an aggregate whose event was recorded a month ago
      When the seat is asked for that tenant's aggregate stream
      Then every event of the stream is answered, oldest first

    @unit
    Scenario: A caller that needs only the later events bounds the read
      Given an aggregate whose event was recorded a month ago
      When the seat is asked for that stream from yesterday on
      Then the event log is read from yesterday on, and that event is not answered

    @unit
    Scenario: Another tenant's stream answers nothing
      When another tenant, or an empty aggregate id, asks the seat for a stream
      Then no event is answered

  Rule: The seat answers a page of streams in one read for upgrade steps

    @unit
    Scenario: A page of streams is answered in one read, each stream oldest first
      Given two streams of one aggregate type in two tenants
      When the seat is asked for both in one read
      Then every event of each stream is answered in its own tenant, each stream oldest first

    @unit
    Scenario: A page of streams answers nothing for a stream asked in another tenant
      When a stream is asked under a tenant that does not hold it, or with an empty aggregate id
      Then no event is answered for it

  Rule: A producer composes the seat beside its refusing store

    @integration
    Scenario: The API process answers one event through its read seat
      Given the API process composed its Eventing runtime with a read seat over the event log
      When something in that process asks the seat for an event the log holds
      Then the event is answered
      And the process's event store still refuses every read by name

Feature: The queries a Langy session key runs are recorded
  Each query a Langy session key runs at the query door or the timeseries route is recorded by the
  authenticated key's id: once as it starts and once as it ends, with both times. A turn can then
  be asked which keys it minted. The record never changes a query's answer or its error, and never
  holds the query up.

  @unit
  Scenario: A Langy key's query is recorded as it starts and as it ends
    Given a Langy session key
    When it runs a query that answers
    Then the record holds the query as started while it runs, and as ok once it answered

  @unit
  Scenario: A Langy key's query is recorded with its start and end times
    Given a Langy session key
    When it runs a query that answers
    Then the record holds the start time while it runs, and the start and end times once it ended

  @unit
  Scenario: A Langy key's query that fails is recorded as failed
    Given a Langy session key
    When it runs a query that throws
    Then the record holds the query as failed and the same error reaches the caller

  @unit
  Scenario: An aborted query is never marked as ended
    Given a Langy session key whose request or run is aborted while its query runs
    When the query settles
    Then the record still holds the query as started

  @unit
  Scenario: A query that never ends stays started
    Given a Langy session key
    When its query never settles
    Then the record holds the query as started

  @unit
  Scenario: Two runs at the same time keep their own queries
    Given two Langy session keys of different projects, each with a query running
    When one query answers and the other throws
    Then one key's record holds ok and the other's holds failed

  @unit
  Scenario: A start that arrives after its end leaves the end standing
    Given a query already recorded as ok
    When its start is written late, or never
    Then the record still holds the query as ok, with its start and end times

  @unit
  Scenario: A store that fails or is slow never changes the query
    Given the record's store refuses every write, or never answers
    When a Langy session key runs a query
    Then the caller gets the same answer or error as without the record
    And a refused write leaves one warning with the key id and the kind of fault, and nothing from the query

  @unit
  Scenario: A slow store never holds a query up
    Given the record's store never answers
    When a Langy session key runs a query
    Then the query answers without waiting for its start or its end, and both are still sent

  @unit
  Scenario: Any other key's query is not recorded
    Given a project credential, an ordinary API key or a CLI access token
    When it runs a query
    Then the store is never called

  @unit
  Scenario: The record keeps each key's queries for a day
    Given queries recorded for two keys
    Then each key's hash holds only its own queries, each once however often it was written
    And each write keeps the hash for a day

  @unit
  Scenario: A key's record stops growing at a fixed number of queries and says so
    Given a key whose record holds as many queries as it may
    When one of those queries ends, and then the key runs one more
    Then the record holds the end, leaves the extra query out, and is marked as capped
    And a record that left nothing out is not marked

  @unit
  Scenario: Each request at the query door and the timeseries route is recorded once
    Given a Langy session key
    When it sends one request to the query door and one to the timeseries route
    Then the record holds exactly one query for each

  @unit
  Scenario: The timeseries route reads the key from the request's authenticated credential
    Given an API process with the analytics module installed
    When the project door resolved a Langy session key, or a project key
    Then the timeseries route's key reach is that API key, or none

  @unit
  Scenario: A request refused before it runs is not recorded
    Given a Langy session key
    When it sends a body the route refuses as malformed
    Then the record holds nothing

  @unit
  Scenario: A dashboard widget read and the legacy analytics path are not recorded
    Given a timeseries read from a dashboard widget or from POST /api/analytics
    When it answers
    Then the record holds nothing

  @unit
  Scenario: A turn lists the Langy keys minted for it, a recovered key included
    Given two keys bound to one turn, one of them recovered and bound again
    Then the turn lists both keys, once each, through the Langy application too
    And another project, conversation or turn lists none of them

  @unit
  Scenario: A turn starts when only its list of keys cannot be written
    Given a store that keeps the key's binding but refuses the turn's list of keys
    When the turn mints its Langy key
    Then the turn gets its key, and one warning holds the key id and the kind of fault
    And a store that refuses the binding itself still stops the mint

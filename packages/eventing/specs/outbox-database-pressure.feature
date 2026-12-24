Feature: Background outbox work gives way when the database is busy

  The worker's process-manager outboxes share one Postgres with the requests people are waiting
  on. Each worker process times a trivial probe query on a connection of its own and bounds how
  many outbox intents it runs at once: the bound halves while the probe is slow, pauses at
  nothing, and grows by one for each calm reading. A message held back spends no delivery
  attempt, and no outbox's trouble stops another's work for good: without room, one intent still
  starts every thirty seconds, the maximum pause. A deployment that states no mode observes only:
  it measures, estimates what would be held, and holds nothing back (ADR-279). The outboxes the
  runtime hosts for its own hand-offs are not gated.

  Background:
    Given a worker process whose outboxes share one database pressure gate

  @unit
  Scenario: A new gate starts by admitting one intent at a time
    When the gate has taken no reading yet
    Then it admits one intent and refuses a second while the first runs

  @unit
  Scenario: A calm probe grows the bound by one
    Given the probe answers quickly and the gate has taken its first probe
    When the gate takes three readings
    Then it admits four intents at once

  @unit
  Scenario: A cold first probe is not a reading
    Given the gate's first probe is slow because its connection is new
    When the gate takes that reading
    Then the bound stays at one
    And that probe is not taken for the quietest one

  @unit
  Scenario: One slow probe tightens the bound until the average falls back
    Given the gate admits eight intents at once
    When one probe is slow and the next are calm
    Then the bound halves on each reading whose weighted average is still slow
    And it grows again by one once the average is calm

  @unit
  Scenario: One very slow probe can pause background work by itself
    Given the gate admits eight intents at once
    When one probe is very slow and the next are calm
    Then background work pauses
    And it resumes once the weighted average is calm again

  @unit
  Scenario: A slow probe halves the bound and then pauses background work
    Given the gate admits eight intents at once
    When the probe turns slow and stays slow
    Then from the first slow probe the bound goes to four, two and one
    And then background work is paused

  @unit
  Scenario: Work resumes one intent at a time when the probe calms
    Given background work is paused
    When the probe answers quickly again
    Then the gate admits one intent at once

  @unit
  Scenario: A probe that fails reads as busy
    Given the gate admits two intents at once
    When the probe query fails
    Then the gate admits one intent at once

  @unit
  Scenario: A probe that never answers reads as busy
    Given a probe query that never answers
    When its deadline passes
    Then the reading counts as busy
    And the gate's next reading does not wait for that probe

  @unit
  Scenario: No second probe starts while one is unanswered
    Given a probe query still running on the store's shared pool after its deadline
    When the gate takes more readings
    Then each reads as busy and starts no other probe
    And the first reading after that query answers or fails probes again

  @unit
  Scenario: An overload longer than a few minutes still reads as busy
    Given background work is paused by slow probes
    When the probes stay slow for twenty minutes
    Then background work is still paused

  @unit
  Scenario: A slow link is not mistaken for a busy database
    Given every probe takes the same time, above the floor
    When the gate takes readings
    Then the bound keeps growing

  @unit
  Scenario: Paused work restarts after the maximum pause
    Given background work has been paused for the maximum pause
    When an outbox asks to run an intent
    Then one intent is admitted
    And the next waits for another maximum pause while the probe stays slow

  @unit
  Scenario: The maximum pause lets one intent start beside a long-running one
    Given background work is paused while an earlier intent is still running
    When each maximum pause passes
    Then one more intent is admitted each time

  @unit
  Scenario: A bound full of hung deliveries still lets one intent start each maximum pause
    Given a calm probe and deliveries that never settle filling the whole bound
    When no intent has started for the maximum pause
    Then one intent of another outbox starts
    And the next waits for another maximum pause while the bound stays full

  @unit
  Scenario: A deployment that states no mode observes only
    Given neither the gate mode nor its floor is set, or both are blank
    When the worker reads its configuration
    Then the gate runs in observe mode with a floor of two milliseconds

  @unit
  Scenario: Observe mode admits everything
    Given the gate is in observe mode and the probe is slow
    When outboxes ask to run intents
    Then every intent is admitted
    And each one that enforce mode would have held is counted

  @unit
  Scenario: Observe mode counts only what enforce would have held
    Given the gate is in observe mode, calm, and would admit four
    When an outbox leases a full batch and starts six intents
    Then two held intents are counted and no held drain

  @unit
  Scenario: Observe mode counts a pause as enforce would run it
    Given the gate is in observe mode and paused, with an intent starting every second
    When a minute passes
    Then every intent is counted as held but the one enforce would start each maximum pause

  @unit
  Scenario: Worker processes do not take their readings in step
    When two gates draw different jitter
    Then they wait different times before their next reading

  @unit
  Scenario: Outboxes sharing the gate run no more than its bound between them
    Given a gate that admits four and two outboxes with a batch size of three
    When both drain at once
    Then each may lease three
    And only four intents start between them, the rest handed back

  @unit
  Scenario: A drain that never settles holds nothing back from the other outboxes
    Given an outbox whose handler never settles, behind a calm gate with room left
    When a healthy outbox beside it has a backlog
    Then every message of the healthy outbox is delivered

  @unit
  Scenario: Backlogged outboxes do not starve a quiet one on a calm database
    Given six outboxes with long backlogs behind a calm gate
    When another outbox gets a single message
    Then that message is delivered while the backlogs are still draining

  @unit
  Scenario: A message leased before the bound fell is handed back
    Given a drain that leased four messages and started two
    When a slow reading halves the bound to two
    Then the gate refuses the third

  @unit
  Scenario: A refused intent spends no attempt
    Given a leased message and a gate with no room
    When the dispatcher offers the message
    Then the lease is released and the message keeps its attempts
    And its handler never ran

  @unit
  Scenario: A held outbox keeps polling at its base interval
    Given a gate with no room
    When the outbox worker drains
    Then it leases nothing and does not back off its poll

  @unit
  Scenario: An outbox leases no more than the gate has room for
    Given a gate with room for two and a batch size of eight
    When the outbox worker drains
    Then it leases two messages
    And drains again at once when both were leased

  @unit
  Scenario: A worker stopped during a reading leases nothing
    Given an outbox worker waiting on the gate's reading
    When the worker is stopped before the reading comes back
    Then it runs no drain

  @unit
  Scenario: The probe runs on its own connection when the composition supplies one
    Given the gate mode is enforce and a probe supplied beside the store
    When a process manager is registered
    Then the gate reads the supplied probe and never the store's

  @unit
  Scenario: The gate's probe opens one connection of its own
    Given a role that runs process managers with the gate on and a database stated
    When the gate takes its first readings
    Then one client with a single connection is opened, at the first reading

  @unit
  Scenario: The gate's probe connection closes with the runtime
    Given the gate's probe has opened its connection
    When the runtime closes
    Then that connection is closed

  @unit
  Scenario: The gate's probe connection closes even when the runtime fails to close
    Given the gate's probe has opened its connection
    When the runtime's own close fails
    Then that connection is closed
    And the caller gets the runtime's error

  @unit
  Scenario: A probe that never answered is replaced only once its connection has closed
    Given a probe that did not answer in time and whose connection is still closing
    When the gate takes more readings
    Then each reads as busy and no other connection is opened
    And the first reading after that connection has closed opens a new one

  @unit
  Scenario: A role with no gate opens no probe connection
    Given a producing role, or the gate mode off
    When the eventing runtime is built
    Then no probe connection is prepared

  @unit
  Scenario: A runtime with the gate off leaves outbox work unbounded
    Given the gate mode is off
    When a process manager is registered
    Then its outbox runs with no gate

  @unit
  Scenario: An outbox the runtime hosts for itself is not gated
    Given the gate mode is enforce and a store that can be probed
    When the runtime hosts an outbox that belongs to no process manager
    Then that outbox leases a full batch and the probe never runs

  @unit
  Scenario: A store that cannot be probed gets no gate
    Given the gate mode is enforce and a store with no probe
    When a process manager is registered
    Then its outbox runs with no gate

  @integration
  Scenario: Background work drops while the database is slow and no message is lost
    Given two outboxes draining a backlog at the bound a quiet database grew
    When the probe turns slow while messages are still waiting
    Then no more than two handlers run at once where eight did
    And once the probe calms the rest of the backlog drains
    And every message is delivered, none retired as dead, each on its first attempt

  @unit
  Scenario: A probe after an idle spell is taken again
    Given a gate whose last probe was more than five seconds ago
    When the next probe is slow, as one that opens a new connection is
    Then that probe is thrown away and a second one is the reading
    And the bound does not tighten and background work is not paused

  @unit
  Scenario: Drains far apart still read a busy database
    Given a gate whose drains come more than five seconds apart
    When the database answers every probe slowly
    Then the bound tightens

  @unit
  Scenario: Observe mode never waits for a reading
    Given observe mode and a database that does not answer the probe
    When an outbox asks how much it may lease
    Then it is handed its whole batch at once

  @unit
  Scenario: A drain with a message handed back waits for the next poll
    Given a gate that refused one of the messages a drain leased
    When the drain settles
    Then the outbox does not lease again at once
    And it asks again at its base interval

  @unit
  Scenario: Observe mode leaves a lease-budget release to drain on at once
    Given observe mode and a drain that hands a message back because its lease budget ran out
    When a producer asks for another drain while that one is running
    Then the outbox drains again at once, as it does with no gate

  @unit
  Scenario: A drain asked for while a message goes back waits for the next poll
    Given a drain still running when a producer asks for another
    When the drain settles with a message the gate refused
    Then the outbox does not lease again at once
    And the next poll answers the request

  @unit
  Scenario: An abandoned drain settling late changes nothing for the drain after it
    Given a drain the watchdog abandoned and its successor, which leased all it was allowed
    When the abandoned drain settles with a message handed back, and then the successor settles
    Then the outbox drains again at once

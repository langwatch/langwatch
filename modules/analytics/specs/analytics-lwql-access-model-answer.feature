Feature: The worker answers whether LangWatchQL's access model is provisioned; the api only reads it

  Whether the LangWatchQL server holds an access model is read from system.users,
  system.settings_profiles and system.row_policies, which only the system credential reads.
  With the app reader on, the api holds no system credential (ADR-272 Decided 3 and 14), so
  the worker probes on its own identity at every reconvergence check and stores the answer per
  LangWatchQL server. A placement gate reads that answer first; it probes only where it holds
  the system credential, as every process does while the reader is off.
  ADR: dev/docs/adr/272-clickhouse-row-policies-enforce-tenancy-for-every-read.md

  @unit
  Scenario: Each reconvergence check stores the access model's answer for its server
    Given a worker whose LangWatchQL server holds a provisioned access model
    When the reconvergence check runs
    Then the answer "provisioned" is stored for that server's origin
    And a LangWatchQL run is then answered without a probe

  @unit
  Scenario: A check that provisions the access model stores the new answer before it ends
    Given a worker whose LangWatchQL server holds no access model, in SQL mode
    When the reconvergence check provisions it
    Then the answer stored for that server is "provisioned" once the check ends

  @unit
  Scenario: A run before any worker has answered is refused as not provisioned yet, where the process cannot probe
    Given a process without the system credential
    And no answer is stored for the LangWatchQL server
    When a LangWatchQL query runs
    Then it is refused with error code lwql_not_provisioned
    And the refusal is logged as not provisioned yet
    And no probe runs and the executor is never called

  @unit
  Scenario: The placement gate probes only in a process holding the system credential
    Given a process holding the system credential whose access model probe would answer "provisioned"
    And no answer is stored for the LangWatchQL server
    When two LangWatchQL queries run
    Then both are answered
    And the probe is called once and its answer is stored

  @unit
  Scenario: A probe that fails stores nothing and the check still completes
    Given a worker whose access model probe fails
    When the reconvergence check runs
    Then no answer is stored
    And the check completes and logs a warning

  @unit
  Scenario: A store that does not answer does not hold the check
    Given a worker whose answer store never answers, as Redis queues commands while it is down
    When the reconvergence check runs
    Then the check gives up on the store after the clock timeout, completes and logs a warning

  @unit
  Scenario: A store that refuses the answer does not fail the check
    Given a worker whose answer store refuses the write
    When the reconvergence check runs
    Then the check completes and logs a warning

  @unit
  Scenario: A stored answer outlives the gap between two checks
    Given the worker stored an answer at one check
    When a LangWatchQL query runs one check interval later, before the next check has stored one
    Then the stored answer still decides it, without a probe

  @unit
  Scenario: An answer the gate stores from its own probe stands for five minutes, as on main
    Given a routed organisation whose private server the gate's own probe found not provisioned
    When its server is provisioned and a LangWatchQL query runs five minutes later
    Then the gate probes afresh and the query is answered
    And only the answer a worker's check stores stands for three check intervals

  @unit
  Scenario: A process that names no LangWatchQL server, or holds no identity to probe with, stores nothing
    Given a process whose config names no server to hold the access model, or names one without the system credential
    When the answer is refreshed
    Then nothing is probed and nothing is stored

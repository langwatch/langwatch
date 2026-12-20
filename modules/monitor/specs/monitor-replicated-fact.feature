Feature: Monitor records that an online evaluation was replicated

  Monitor records a lw.monitor.replicated fact on its own monitor_lifecycle pipeline once a
  replicated monitor's row exists, in the same project or another one. Peers react from their
  own side (automation copies the source's follow-up actions onto the copy). The fact carries
  ids only: the copy's project and id, the source's project and id, and the actor or null.
  Design: the online evaluations makeover, delivery 4.9.

  @unit
  Scenario: Replicating a monitor records its replicated fact
    Given a monitor "monitor_1" in the project
    When a member replicates it into another project
    Then a lw.monitor.replicated fact is recorded with the copy's ids and "monitor_1" as its source

  @unit
  Scenario: A replicated fact that cannot be recorded does not undo the copy
    Given the event store refuses the fact
    When a monitor is replicated
    Then the copy still exists and the lost fact is logged with its ids

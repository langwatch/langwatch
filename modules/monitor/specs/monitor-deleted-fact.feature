Feature: Monitor records that an online evaluation was deleted

  Monitor records a lw.monitor.deleted fact on its own monitor_lifecycle pipeline whenever a
  monitor row is removed: by a person, with its experiment, or with its deleted evaluator.
  Peers react from their own side (automation removes the evaluation's follow-up actions). The
  fact carries ids only. Design: the online evaluations makeover, delivery 4.7.

  @unit
  Scenario: Deleting a monitor records its deleted fact
    Given a monitor "mon-1" in the project
    When it is deleted
    Then a lw.monitor.deleted fact is recorded for "mon-1" with the project id

  @unit
  Scenario: Deleting an experiment's monitors records a fact for each
    Given two monitors published from experiment "exp-1"
    When the experiment's monitors are deleted
    Then a deleted fact is recorded for each of them

  @unit
  Scenario: An experiment's monitors are deleted only as far as their facts are recorded
    Given a monitor published from experiment "exp-1"
    And another monitor published from "exp-1" after the experiment's monitors were read
    When the experiment's monitors are deleted
    Then only the monitor that was read is deleted, with its deleted fact
    And the monitor published later is left in place

  @unit
  Scenario: A monitor removed with its deleted evaluator records its deleted fact
    Given a monitor that runs evaluator "ev-1"
    When evaluator's deleted fact for "ev-1" is handled
    Then a deleted fact is recorded for the monitor

  @unit
  Scenario: A fact that cannot be recorded does not undo the delete
    Given monitor_lifecycle is not registered in this process
    When a monitor is deleted
    Then the monitor is still deleted and the lost fact is logged with its ids

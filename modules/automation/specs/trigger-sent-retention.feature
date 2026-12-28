Feature: Trigger-sent retention

  Every fire an automation records is a TriggerSent row: one per trace for a
  trace automation, one per run for a scheduled report, one per incident for a
  graph alert. A row with no custom graph (a trace or report fire) goes once it
  was created more than ninety days ago. The fire history and
  the "currently firing" reads count those rows, so they are kept ninety days
  and then pruned once a day by automation's own scheduled process manager.

  An open graph-alert incident is never pruned, however old: its row is the
  claim that keeps a second evaluator from notifying again, and a row holding an
  open-incident key is never touched. A resolved
  incident goes once both its fire and its resolution are past retention, except
  the latest row of its trigger and graph: the next incident's fire digest
  chains from it, so pruning it would repeat an earlier digest and its claims.
  Only a newer resolved row counts: an open claim may still be dropped, and the
  digest would then fall back to the row the prune removed.

  @unit
  Scenario: The trigger-sent prune wakes once a day and asks for one prune
    Given the automations pipeline
    When the trigger-sent retention process manager wakes
    Then it schedules itself every twenty-four hours
    And it emits one prune intent keyed by the wake instant

  @unit
  Scenario: The trigger-sent prune deletes in bounded batches up to a cap per run
    Given more expired fire rows than one run may delete
    When the prune intent runs
    Then each delete asks for at most five thousand rows
    And the run stops once it reaches its cap of one million rows
    And the next run carries on with the rest

  @unit
  Scenario: A backlog of one and a half million expired rows drains within two daily runs
    Given a table with 1,600,000 expired fire rows and the registered batch size and cap
    When the prune runs on two consecutive wakes
    Then every expired row is gone after the second run

  @unit
  Scenario: The trigger-sent prune stops at its wall-clock budget
    Given every delete statement is slow
    When the prune runs past its ten minute budget
    Then it issues no further delete and leaves the rest for the next run

  @unit
  Scenario: The trigger-sent prune stops at the first short batch
    Given fewer expired fire rows than one batch
    When the prune intent runs
    Then it deletes them with one statement and stops

  @integration
  Scenario: A trace fire older than ninety days is pruned and a younger one is kept
    Given a trace fire created a hundred days ago and one created ten days ago
    When the prune runs
    Then the old fire is gone and the recent one remains

  @integration
  Scenario: An open graph-alert incident is kept however old it is
    Given a graph-alert incident opened a hundred days ago and still firing
    And a legacy graph row with no incident key and no resolution
    And a row with no custom graph that still holds an open-incident key
    When the prune runs
    Then all three rows remain

  @integration
  Scenario: A resolved graph-alert incident goes once its resolution is past retention
    Given a graph-alert incident opened and resolved more than ninety days ago
    And one opened a hundred days ago but resolved ten days ago
    When the prune runs
    Then the first is gone and the recently resolved one remains

  @integration
  Scenario: A report fire older than ninety days is pruned and a younger one is kept
    Given a report fire recorded a hundred days ago and one recorded ten days ago
    When the prune runs
    Then the old report fire is gone and the recent one remains

  @unit
  Scenario: The memory twin prunes a report fire past retention and keeps a recent one
    Given a memory fire history with a report fire a hundred days old and one ten days old
    When the prune intent runs
    Then the old report fire is gone and the recent one remains

  @integration
  Scenario: A trigger whose incidents are all past retention keeps its latest one
    Given a graph alert whose three incidents were all opened and resolved over ninety days ago
    When the prune runs
    Then the two older incidents are gone and the latest one remains

  @integration
  Scenario: A value alert keeps the latest resolved incident of each group
    Given a value alert whose incidents of two groups were all resolved over ninety days ago
    When the prune runs
    Then the latest resolved incident of each group remains, since a retried fire's digest chains from it
    And the older incident of a group is gone

  @integration
  Scenario: A resolved incident stays while the only newer row is an open claim
    Given a graph alert incident resolved over ninety days ago
    And a newer incident of the same alert still holding its open claim
    When the prune runs
    Then both rows remain

  @unit
  Scenario: The memory twin keeps a resolved incident while only an open claim is newer
    Given a memory store whose old resolved incident is followed only by an open one
    When the prune intent runs
    Then both incidents and their fire rows remain

  @unit
  Scenario: The memory twin keeps a trigger's latest graph-alert row however old
    Given a memory store whose graph alert has three incidents all past retention
    When the prune intent runs
    Then only the latest incident and its fire row remain

Feature: A pipeline's event admission

  A pipeline may declare which of its events may still be written. It is asked before a command's
  events are stored, and again when a queued projection job runs, because the answer can change
  while the job waits.

  @unit
  Scenario: An event a pipeline no longer admits is never stored
    Given a pipeline that admits no event of one aggregate
    When a command produces an event of that aggregate and one of another
    Then only the other event is stored

  @unit
  Scenario: A queued projection job skips an event the pipeline no longer admits
    Given an event stored and queued for a fold and a map projection
    When the pipeline stops admitting its aggregate before the jobs run
    Then neither projection writes anything for it
    And the projections of the other aggregates are written

  @unit
  Scenario: A state rebuild leaves out the history the pipeline no longer admits
    Given an aggregate whose history holds an event the pipeline no longer admits
    When a missed event of the aggregate rebuilds its state projection
    Then the state is built from the admitted events only

  @unit
  Scenario: A projection job whose admission cannot be answered is retried
    Given an event queued for a projection
    When the admission cannot answer on the first delivery
    Then the job is delivered again and the projection is written

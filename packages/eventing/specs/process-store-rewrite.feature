Feature: A process manager's kept data can be rewritten for an erasure
  A process manager keeps copies of what it was told: its state, and the payload of every intent it
  sent or will send. When a person's data is erased, the module that owns the process replaces those
  copies in place (ADR-217), so the work still happens and its retries, dedup and retention hold.

  @integration
  Scenario: Only the rows that hold an erased value are rewritten
    Given two projects whose intents and states name the same values
    When one project's rows naming one value are rewritten
    Then that project's payloads and states naming it are replaced, in every status
    And its other rows and the other project's rows are unchanged

  @integration
  Scenario: A rewritten intent keeps its place in the queue
    Given a pending intent another worker is delivering
    When its payload is rewritten
    Then its status, attempts and lease are unchanged
    And the rewrite says one selected intent is being delivered

  @integration
  Scenario: A transition that read the old state cannot write it back
    Given a worker read a process state
    When that state is rewritten before the worker commits
    Then the commit is refused as a revision conflict
    And the next due wake is kept

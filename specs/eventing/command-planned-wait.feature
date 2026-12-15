Feature: A command that waits on other work counts as waiting, not as failed
  As an operator reading the eventing dashboards
  I want a command whose handler waits on work still running elsewhere counted apart from failures
  So that a wait of hours, which the queue re-runs without spending an attempt
  (packages/group-queue/specs/planned-wait.feature), does not show as a steady rate of failed commands

  @unit
  Scenario: A command whose handler waits counts as waiting, not as failed
    Given a command handler that throws a queue error marked as a wait
    When the command is processed, alone or in a coalesced batch
    Then es_command_total counts it under the status "waiting" and not "failed"
    And the wait still reaches the queue, so the queue re-runs the command
    And a wait marked non-retryable, which the queue does not re-run, counts as failed

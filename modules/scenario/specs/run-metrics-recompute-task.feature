Feature: The scenario-run-metrics-recompute task asks again for a run's trace metrics

  A finished run's computeRunMetrics command waits for its trace summary and
  gives up after its last retry, recording nothing for that trace. When the
  summary was only late (the worker fell behind, for instance), the operator
  names the runs, and optionally the traces, and the task sends the same pull
  command again at the run's own finish time. Nothing is sent without --apply.

  The traces are the ones the run's state holds now. RunFinished took its list
  from every earlier snapshot and message, so a trace a later snapshot dropped
  is not found from the run alone, and naming it is refused as outside the run.

  # services/run-metrics-recompute.service.ts, tasks/run-metrics-recompute.task.ts

  @unit
  Scenario: A dry run reports what would be sent and sends nothing
    Given a finished run whose trace has a summary and no metrics yet
    When the operator runs the task without --apply
    Then the trace is reported as one that would be sent
    And no computeRunMetrics command is sent

  @unit
  Scenario: Applying sends the pull command at the run's finish time for each trace still missing metrics
    Given a finished run with two traces that have summaries and no metrics yet
    When the operator runs the task with --apply naming only the run
    Then computeRunMetrics is sent for each trace in pull mode with retry count zero
    And each command carries the run's finish time as its occurredAt

  @unit
  Scenario: A trace whose metrics are already on the run is not sent again
    Given a finished run whose trace already has its metrics folded onto the run
    When the operator runs the task with --apply
    Then the trace is reported as already computed
    And no computeRunMetrics command is sent

  @unit
  Scenario: A trace whose summary is still missing is reported and not sent
    Given a finished run whose trace has no summary
    When the operator runs the task with --apply
    Then the trace is reported as still missing its summary
    And no computeRunMetrics command is sent

  @unit
  Scenario: An unknown run, an unfinished run or a trace outside the run is reported and not sent
    Given a run id no run has, a run that has not finished, and a trace id the run does not hold
    When the operator runs the task with --apply naming each
    Then each is reported by its reason
    And no computeRunMetrics command is sent

  @unit
  Scenario: A trace the handler would record nothing for is reported as nothing to compute
    Given a finished run whose trace has a summary with no role-attributed spans and no cost
    When the operator runs the task with --apply, and again
    Then the trace is reported as nothing to compute each time
    And no computeRunMetrics command is sent

  @unit
  Scenario: A failed read or send is reported, the rest still go, and the task fails naming how many
    Given a finished run with three traces still missing metrics
    And reading the first trace's summary fails and sending the second trace's command fails
    When the operator runs the task with --apply
    Then the first is reported as a failed read and the second as a failed send
    And the third trace's metrics are still recorded on the run
    And the task fails naming how many targets failed

  @unit
  Scenario: A malformed target is refused with the usage and nothing is read
    When the operator runs the task with no target, or one without a run id
    Then the task refuses with its usage line
    And no run is read and no command is sent

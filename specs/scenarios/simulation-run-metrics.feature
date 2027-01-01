Feature: Simulation Run Cost and Latency Metrics

  Scenario runs need pre-computed cost and latency metrics so the suites page
  can display them without joining traces at query time. Per-role cost and
  latency are accumulated in the traceSummary fold projection as spans arrive
  (using the langwatch.scenario.role attribute).

  The trace-side subscriber acts as an ECST (Event-Carried State Transfer)
  publisher: after a trace stabilises (60s of no new spans), it publishes
  the metrics to the simulation pipeline. The simulation-side subscriber
  (traceMetricsSync) on RunFinished handles the reverse ordering via
  pull-based computation with deferred retry for late traces.

  Metrics are stored as Maps: RoleCosts Map(String, Float64) and
  RoleLatencies Map(String, Float64) — extensible for new roles/metrics
  without schema changes.

  Background:
    Given a project with simulation runs stored in ClickHouse
    And traces are processed via the trace-processing pipeline
    And simulation runs are processed via the simulation-processing pipeline

  # ---------------------------------------------------------------------------
  # Role Attribution (SDK side)
  # ---------------------------------------------------------------------------

  # PARKED. The executor that stamps `scenario.role` is the scenario SDK's, in
  # its own repository; this repository only READS the attribute (the read is
  # bound by `scenario-role-metrics.rules`' tests). Nothing here, or on main,
  # can make this scenario true.
  @unit @unimplemented
  Scenario: Scenario executor sets role attribute on agent spans
    Given a scenario with an AgentAdapter, UserSimulatorAgent, and JudgeAgent
    When the scenario executor calls each agent
    Then each agent's span has a "langwatch.scenario.role" attribute
    And the AgentAdapter span has role "Agent"
    And the UserSimulatorAgent span has role "User"
    And the JudgeAgent span has role "Judge"

  # ---------------------------------------------------------------------------
  # Trace summary fold: per-role accumulation
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Trace summary fold accumulates per-role cost and latency from spans
    Given a trace with spans:
      | role  | durationMs | cost  |
      | Agent | 1200       | 0.003 |
      | User  | 800        | 0.001 |
      | Judge | 500        | 0.002 |
    When all spans are folded into the trace summary
    Then the fold state has totalCost 0.006
    And roleCosts is {"Agent": 0.003, "User": 0.001, "Judge": 0.002}
    And roleLatencies is {"Agent": 1200, "User": 800, "Judge": 500}

  @unit
  Scenario: Trace summary fold ignores spans without role attribute
    Given a trace with spans that have no "langwatch.scenario.role" attribute
    When all spans are folded into the trace summary
    Then roleCosts is empty
    And roleLatencies is empty
    And totalCost is computed normally from all spans

  # ---------------------------------------------------------------------------
  # Scenario subscriber to trace's span event
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Scenario's subscriber publishes metrics after the trace settles
    Given a trace with scenario.run_id "run-1" and role cost data
    When the trace settles (60s after the last span)
    Then scenario reads the trace summary through TraceApi and dispatches computeRunMetrics
    And the simulation pipeline receives and applies the metrics

  @integration
  Scenario: Scenario's subscriber ignores non-scenario traces
    Given a trace without scenario.run_id in its attributes
    When the trace settles
    Then no computeRunMetrics command is dispatched

  # Every span of every trace is offered to this subscriber. A job per trace
  # that only finds out the trace is no simulation takes a worker slot and
  # several trace_summaries reads, so ordinary traffic must not start one.
  @unit
  Scenario: Only a span that names a simulation run starts the metrics sync
    Given spans arrive on trace's pipeline
    When scenario's span metrics sync is offered them
    Then a span carrying scenario.run_id is admitted
    And a span without one, or with an empty one, starts no job and no read

  # The scenario SDKs set the id on the turn and run spans. An OpenTelemetry
  # exporter may set it on the resource, or nest it under a "scenario" key: the
  # trace summary reads all three.
  @unit
  Scenario: The run id starts the metrics sync wherever the trace summary reads it
    Given a span with scenario.run_id on the span, on its resource or nested under "scenario"
    When scenario's span metrics sync is offered it
    Then the span is admitted

  # The first span of a trace need not be the one that names the run, and one
  # that does is enough: the metrics are read from the whole trace summary.
  @unit
  Scenario: A run id on a later span still starts the metrics sync
    Given a trace whose first span has no scenario.run_id
    When a later span of the trace carries it
    Then the sync starts for the trace and reads the summary of all its spans

  # An agent called over HTTP sends its own spans, without the run id, and may
  # send them after the first pass has read the summary.
  @unit
  Scenario: Spans that arrive after the first pass still reach the run's metrics
    Given a simulation trace whose metrics were computed 60 seconds after its last marked span
    When 10 minutes have passed since that span
    Then the summary is read once more and computeRunMetrics is dispatched again
    And the run shows the second result in place of the first, not the sum of both

  @unit
  Scenario: A repeated metrics pass is recorded on the run once
    Given a metrics pass whose result is already on the run
    When the same pass is delivered again
    Then its event carries the same idempotency key
    And the run is not written again

  @unit
  Scenario: A metrics sync queued before the filter existed still runs
    Given a job queued by the previous release whose data holds no readable span
    When scenario's span metrics sync handles it
    Then it reads the trace summary and dispatches computeRunMetrics for a simulation trace

  # ---------------------------------------------------------------------------
  # Simulation-side subscriber: pull-based on RunFinished
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Simulation-side subscriber dispatches pull-based computation on RunFinished
    Given a simulation run with TraceIds ["trace-1", "trace-2"]
    And trace "trace-1" has metrics already applied via ECST
    And trace "trace-2" has no metrics yet
    When the simulation run finishes
    Then the subscriber dispatches computeRunMetrics (pull mode) for both traces
    And re-processing "trace-1" is collapsed by idempotent metrics storage

  @integration
  Scenario: Pull-mode command reads trace summary and emits event
    Given a computeRunMetrics command for "trace-1" with no metrics in payload
    And the trace summary store has data for "trace-1"
    When the command handler processes the command
    Then it reads the trace summary from the store
    And emits a MetricsComputed event with the trace's cost and latency data

  @integration
  Scenario: Pull-mode command schedules deferred retry for missing traces
    Given a computeRunMetrics command for "trace-1" with no metrics in payload
    And the trace summary store has no data for "trace-1"
    When the command handler processes the command
    Then it schedules a deferred retry with incremented retryCount
    And no MetricsComputed event is emitted

  # A summary with no role-attributed span and no cost is the trace's settled
  # shape, not a summary still filling in. Retrying repeats the same read; a
  # trace whose spans are still arriving is computed again when it settles.
  @unit
  Scenario: Pull-mode command treats a trace with nothing to aggregate as final
    Given a computeRunMetrics command for "trace-1" with no metrics in payload
    And the trace summary for "trace-1" has no span with a scenario role and no cost
    When the command handler processes the command
    Then no MetricsComputed event is emitted
    And no deferred retry is scheduled

  # ---------------------------------------------------------------------------
  # Fold projection: metrics_computed event
  # ---------------------------------------------------------------------------
  # The fold still accumulates per-trace metrics for the run record. In
  # addition (ADR-094), each metrics_computed event is appended verbatim to
  # the simulation_run_metrics ClickHouse table (ReplacingMergeTree keyed
  # TenantId/ScenarioRunId/TraceId) by the simulationRunMetrics map
  # projection, which makes retry re-deliveries exactly-once; cross-trace
  # aggregation happens at read time.

  @unit
  Scenario: Simulation fold stores per-trace metrics and recomputes aggregates
    Given a simulation run state with empty TraceMetrics
    When a metrics_computed event is applied for traceId "trace-1" with totalCost 0.003 and roleCosts {"Agent": 0.003}
    Then TraceMetrics contains an entry for "trace-1"
    And TotalCost is 0.003
    And RoleCosts contains "Agent" with value 0.003
    When a second metrics_computed event is applied for traceId "trace-2" with totalCost 0.002 and roleCosts {"Judge": 0.002}
    Then TotalCost is 0.005
    And RoleCosts contains "Agent" with 0.003 and "Judge" with 0.002

  @unit
  Scenario: Reprocessing a trace replaces its entry (idempotent)
    Given a simulation run with TraceMetrics containing "trace-1" with totalCost 0.003
    When a metrics_computed event is applied for "trace-1" with totalCost 0.004
    Then TraceMetrics["trace-1"].totalCost is 0.004
    And TotalCost reflects the updated value

  # ---------------------------------------------------------------------------
  # Convergence: both arrival orders handled
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Metrics computed regardless of arrival order — trace first
    Given trace "trace-abc" arrives and is processed before the simulation finishes
    When the trace stabilises (60s after last span)
    Then the trace-side ECST subscriber publishes metrics to the simulation run

  @integration
  Scenario: Metrics computed regardless of arrival order — simulation first
    Given a simulation run finishes with TraceIds ["trace-abc"]
    And trace "trace-abc" has not arrived yet
    When the RunFinished subscriber dispatches computeRunMetrics (pull mode)
    Then the command schedules a deferred retry
    And when "trace-abc" eventually arrives, the retry succeeds

  # ---------------------------------------------------------------------------
  # Multiple traces per run
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Metrics aggregate across multiple trace IDs as they arrive
    Given a simulation run with TraceIds ["trace-1", "trace-2"]
    And trace "trace-1" has Agent cost 0.003 and Agent latency 1200ms
    And trace "trace-2" has not arrived yet
    When trace "trace-1" stabilises
    Then metrics are computed from trace-1 only (partial)
    When trace "trace-2" later arrives with Agent cost 0.002 and Agent latency 800ms
    Then metrics are recomputed from both traces (complete)
    And totalCost reflects the sum across all traces

  # ---------------------------------------------------------------------------
  # Backward compatibility
  # ---------------------------------------------------------------------------

  @integration
  Scenario: Old runs without role attributes still get total cost from trace
    Given a simulation run with TraceIds ["trace-old"]
    And trace "trace-old" has spans WITHOUT "langwatch.scenario.role" attributes
    But the trace summary has totalCost 0.010
    When the subscriber computes metrics
    Then totalCost is 0.010
    And roleCosts is empty
    And roleLatencies is empty

  # ---------------------------------------------------------------------------
  # No tracing scenario
  # ---------------------------------------------------------------------------

  @unit
  Scenario: Run with no trace IDs leaves metrics empty
    Given a simulation run that finished with empty TraceIds
    When the RunFinished event is processed
    Then no metrics computation is triggered
    And TotalCost remains null

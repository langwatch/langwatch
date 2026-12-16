Feature: Composing durable experiment-run processing

  Durable experiment-run processing is a queue consumer. It folds a run's
  progress, cost and pass rate from the five commands the workbench and the
  trace pipeline send, and writes the fold to one ClickHouse table while
  appending every individual result to another.

  Nothing about that needed the App, and yet only the App could build it: the
  run-state repository and the item append store were pre-built in the
  composition root, the Redis read-through cache over the fold was added by the
  pipeline registry, and neither of the two files was the feature's — so a
  process holding a ClickHouse client and a Redis still had no way to compose
  the pipeline. Stating the assembly in the feature is what makes it buildable
  by whichever process consumes it.

  The cache is part of the pipeline rather than an optimisation over it. It
  carries the applied-event ids a redelivery is dropped on, and this fold
  accumulates by addition — every target and evaluator result adds to the run's
  counts, costs and pass rate — so a graph composed without one double-counts a
  redelivered result and can complete a run on numbers that never happened.

  @unit
  Scenario: Durable processing composes from one tenant-keyed client and one Redis
    Given a process that can route a tenant to its ClickHouse instance, and its own Redis
    When it composes durable experiment-run processing
    Then the pipeline registers the same eight commands the App registers
    And it registers the run-state fold and the run-item append the App registers

  @unit
  Scenario: Run state is written through the client this graph resolved
    Given durable experiment-run processing composed over a tenant-keyed client
    When a run's folded state is stored
    Then the client is resolved for the tenant the state names
    And the row is stamped with the retention the substrate already carries

  @unit
  Scenario: Run items are written through the same client and retention
    Given durable experiment-run processing composed over a tenant-keyed client
    When one run result is appended
    Then it is written to the run-item table through the client this graph resolved
    And it is stamped with the retention the substrate already carries

  @unit
  Scenario: A run's row keeps its tenant's retention, the same as its items
    Given durable experiment-run processing composed with a platform default retention
    And a tenant whose experiment retention is longer than that default
    When a run's folded state is stored and one of its results is appended
    Then the run row and the result row are both stamped with the tenant's retention
    So a run never expires from the list while its results are still stored

  @integration
  Scenario: Deploy rebuilds every run's summary row from its events with the tenant's retention
    Given run summary rows stored before they carried their tenant's retention
    And the run events still in the event log, stamped with the tenant's retention
    When the worker runs experiment's deploy steps
    Then a background step that waits for the old writers refolds the run state lane from the start of the log
    So runs whose rows expired early come back, and every row carries the tenant's retention

  @unit
  Scenario: A refolded run keeps the time it ran and its place among the experiment's runs
    Given two runs of one experiment that ran an hour apart
    When their summary rows are refolded from the event log later, in either order
    Then each row is dated by its run's first event, not by the refold
    And the runs keep their order, so run numbers and the change against the previous run stay the same

  @unit
  Scenario: A run refolded at deploy is listed once
    Given a run whose summary row was written twice with the same version
    When ClickHouse has not merged the two rows yet
    Then the run list returns the run once

  @integration
  Scenario: A run with an unmerged duplicate row takes one slot on the paged run list
    Given three runs of one experiment, one of them with its summary row written twice
    When ClickHouse has not merged the two rows and the run list is read one run per page
    Then each page holds one run, no run shows on two pages, and the total counts three runs

  @unit
  Scenario: Both graphs cache the run-state fold under one keyspace
    Given durable experiment-run processing composed by a background worker
    When a run's folded state is stored
    Then the cache entry is written under the keyspace the App also reads

  @unit
  Scenario: Producer and consumer honour one fold cache TTL
    Given a fold cache TTL named in the environment
    When the worker composes durable experiment-run processing
    Then cache entries are written with that TTL
    And a process that names none falls back to the replication-lag floor

  @unit
  Scenario: The worker mounts the pipeline rather than being handed one
    Given a worker graph composed with no experiment capability passed in
    When the graph is composed
    Then the experiment feature is mounted anyway, built from this process's own substrate

  # Measured against main on 2026-09-21: GET /api/experiments/runs/{runId}
  # and its /results twin answered an unattributed 503 on this branch and a
  # plain 404 on main. Both only READ a run's progress, but the guard they
  # went through demanded the write-side run loop as well.
  @unit
  Scenario: Polling a run does not need the run loop that starts one
    Given a process that composed the progress store but no run loop
    When a caller polls a run
    Then the progress store answers the poll
    But starting a run is still refused by name

  @unit
  Scenario: Run progress is derived from the deployment's own Redis
    Given a process that reads a redis member
    When its experiment infrastructure is built
    Then the run-progress store is composed from that member
    And a process with no redis member composes none

  @unit
  Scenario: A read with no progress store refuses by name
    Given a process that composed no progress store
    When a caller polls a run
    Then the read is refused by name rather than crashing

  @unit
  Scenario: A run write before the run pipeline is registered refuses by name
    Given an experiment process whose run pipeline senders are not connected yet
    When a run is started or a trace's cost is sent
    Then the write is refused naming experiment_run_processing

  @unit
  Scenario: Run writes and a trace's cost go out on the run pipeline's own senders
    Given an experiment process whose run pipeline senders are connected
    When a run is started and a trace's cost is sent for it
    Then each lands on its own command's sender, unchanged

  @integration
  Scenario: The worker registers the run pipeline from experiment's own declaration
    Given the experiment module installed in a worker over memory stores
    When the process boots
    Then experiment_run_processing is among the pipelines it hosts

  @integration
  Scenario: Building the run pipeline reads no retention from its peer
    Given the experiment module installed in a worker
    When the process boots and builds the run pipeline
    Then the platform default retention has not been read yet

  @integration
  Scenario: The run pipeline declares each tenant's retention from data retention
    Given the experiment module installed in a worker
    When the process boots and registers experiment_run_processing
    Then the pipeline's retention for a tenant is data retention's answer for that project

  @integration
  Scenario: A DSPy step is stamped with its tenant's traces retention
    Given the experiment module installed in a worker whose project keeps traces 91 days
    When a DSPy step is recorded for that project
    Then its dspy_steps row is stamped with 91 retention days, not a fixed default

  @unit
  Scenario: A settled trace whose run no experiment recorded folds no cost
    Given a settled experiment trace whose run id no experiment recorded
    When experiment reacts to the trace
    Then no run metrics are recorded for it

  @unit
  Scenario: Experiment reacts only to spans that carry a run id
    Given a span arrives on trace's pipeline
    When experiment's trace metrics subscriber is offered it
    Then a span carrying evaluation.run_id is admitted and settles per trace
    And a span without one mints no job and no read

  @unit
  Scenario: A failed run-metrics send is retried, not dropped
    Given a settled experiment trace with cost whose run is recorded
    When sending its run metrics fails
    Then the reaction throws so the queue redelivers it

  @integration
  Scenario: The optimizer log prices against the project's cost rules and the static catalogue
    Given a worker whose model-provider peer holds one custom cost rule for the project
    When the experiment module lists the project's model costs
    Then the custom rule comes first, followed by the static catalogue's rates

  @unit
  Scenario: Metrics jobs the previous release queued on trace run on experiment's lane
    Given the previous release queued span_received jobs under "trace_processing:reactor:experimentMetricsSync"
    When experiment's run pipeline is built
    Then it aliases that key to its peer lane "traceSpanMetricsSync" for span_received, for one release
    And a job of that key carrying any other event type is acknowledged with a log line, not blocked

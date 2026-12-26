Feature: Experiment service boundary

  @unit
  Scenario: Required reads throw on absence
    Given no active experiment exists for the project and id
    When the Experiment service reads it
    Then ExperimentNotFoundError is thrown

  @unit
  Scenario: Slugs remain unique inside a project
    Given an active experiment already uses a slug
    When another experiment is saved with that requested slug
    Then the service allocates the next numeric slug

  @integration
  Scenario: A workbench saved without an id gets an experiment id
    Given a workbench setup that names no experiment id
    When it is saved as a new experiment
    Then the experiment's id starts with "experiment_", like every other experiment's

  @unit
  Scenario: Archived experiments cannot be resurrected
    Given an experiment is archived
    When a stale client saves the same id
    Then ExperimentNotFoundError is thrown

  @unit
  Scenario: Archive does not cross persistence boundaries
    Given an experiment links a workflow and monitor
    When the Experiment service archives it
    Then only Experiment persistence is changed
    And the transport composes WorkflowService and MonitorService cleanup

  @unit
  Scenario: DSPy steps use the Experiment service
    Given a DSPy optimiser reports a step for an experiment run
    When the step is written and read
    Then the Experiment service validates the Zod 4 value
    And uses its private ClickHouse repository

  @integration
  Scenario: Batch-result presentation remains controlled and portable
    Given app transport has loaded experiment run values
    When it renders batch results
    Then Experiment web preserves controlled result tables, comparisons, and CSV
    And the app keeps routing, polling, feature gates, drawers, and named rendering actions

  # ── The SDK's create-or-take door: POST /api/experiment/init ─────────
  # Every refusal below is a handled error in the canonical envelope.

  @unit
  Scenario: A create-or-take call with no credential is refused before the body is read
    Given a request to the experiment create-or-take door carrying no project key
    When the door answers
    Then it refuses at 401 with code "missing_credentials"
    And nothing is read from the experiment store

  @unit
  Scenario: A key without permission to manage experiments is refused as sent
    Given a project key that may not manage experiments
    When it calls the experiment create-or-take door
    Then the door refuses at 403 with code "api_key_permission_denied" naming the permission
    And nothing is read from the experiment store

  @unit
  Scenario: A body that is not valid JSON gets the door's own bare sentence
    Given a request carrying a body that is not valid JSON
    When the experiment create-or-take door answers
    Then it refuses at 400 with code "malformed_request"

  @unit
  Scenario: A body naming neither identifier is refused with the validation sentence
    Given a request naming neither an experiment slug nor an experiment id
    When the experiment create-or-take door answers
    Then it refuses at 422 with code "validation_error"
    And nothing is created

  @unit
  Scenario: A plan whose experiment limit is reached is refused with the limit in the body
    Given a project whose plan already holds its maximum experiments
    When it calls the experiment create-or-take door with a free slug
    Then it refuses at 403
    And the body carries code "resource_limit_exceeded" with limitType, current and max in meta

  @unit
  Scenario: A free slug creates the experiment and answers the app path
    Given a project key that may manage experiments and a free slug
    When it calls the experiment create-or-take door
    Then the experiment is created
    And the body carries its slug and the app path built from the project's slug

  @integration
  Scenario: A browser caller without evaluations:manage cannot abort a run
    Given a browser caller that lacks evaluations:manage for the project in the abort body
    When it calls the workbench abort door
    Then it is refused at 403 before the abort operation runs

  @unit
  Scenario: Saving a wizard experiment whose workflow is gone is refused
    Given a wizard experiment whose workflow no longer resolves in the project
    When the wizard saves it
    Then experiment_workflow_not_found is reported with status 404 and no version is written

  @unit
  Scenario: A new wizard experiment's first save creates its workflow with one version
    Given a wizard experiment with no workflow yet
    When the wizard saves it
    Then its workflow is created with the wizard's graph as its first version, attributed to the caller
    And no second version is written

  @unit
  Scenario: A wizard experiment's later save writes a version into its existing workflow
    Given a wizard experiment whose workflow resolves in the project
    When the wizard saves it again without a commit message
    Then one autosaved version is written into that workflow, attributed to the caller

  @unit
  Scenario: A wizard experiment without an evaluator is not saved as a monitor
    Given a wizard experiment whose graph has no evaluator node
    When it is saved as a monitor
    Then experiment_not_ready_for_monitor is reported with status 400 and no monitor is written

  @unit
  Scenario: A wizard experiment with an evaluator is published as a monitor
    Given a wizard experiment whose graph has an evaluator with parameters
    When it is saved as a monitor
    Then the monitor carries the evaluator's check type and its parameters by identifier

  @unit
  Scenario: A lookup naming neither an id nor a slug is refused
    Given a lookup with neither an experiment id nor a slug
    When the experiment is looked up
    Then validation_error is reported with status 400

  @unit
  Scenario: Copying from a project the caller cannot manage evaluations in is refused
    Given the caller cannot manage evaluations in the source project
    When they copy an experiment from it
    Then permission_denied is reported with status 401 and nothing is read from the source

  @unit
  Scenario: Copying a workflow experiment whose workflow is gone is refused
    Given a workflow-backed experiment whose workflow no longer resolves
    When the caller copies it into another project
    Then experiment_workflow_not_found is reported with status 404

  @unit
  Scenario: The legacy wizard's preconditions and trace mappings keep main's shape
    When the legacy wizard saves a setup with preconditions and trace mappings
    Then each precondition carries its field, rule and value, with an optional key and subkey
    And the trace mappings carry their mapping and expansions
    And a precondition or mapping missing a required part is refused

  @integration
  Scenario: The run list is not answered as an experiment named runs
    Given every experiments REST family is mounted in the module's order
    When a caller lists runs at GET /api/experiments/runs without an experimentSlug
    Then the run list answers 400 asking for experimentSlug
    And no experiment called "runs" is looked up

  @unit
  Scenario: A saved HTTP agent target keeps no credentials in the experiment's saved state
    Given an experiment's setup has a target that runs a saved HTTP agent
    When the setup is saved
    Then the stored target keeps the agent id and the request shape
    And it keeps no header values and no authentication

  @unit
  Scenario: Reading an experiment never returns credentials an older saved state holds
    Given an experiment saved earlier holds an HTTP target with headers and authentication
    When the workbench, the experiment or the evaluations list is read
    Then the answered target carries neither headers nor authentication
    And the saved agent's credentials are read by agent id when the row runs

  # The (experiment, run) pairs travel as one query parameter in the request
  # URL, and ClickHouse refuses a field over 128 KiB. A list read can hold
  # 10,000 runs, so the cost and score lookups go a bounded number at a time.
  @unit
  Scenario: Listing a project with many runs reads their costs and scores in bounded batches
    Given experiments whose run history holds more runs than one lookup carries
    When the runs of those experiments are listed
    Then the costs and scores are read in batches that each name a bounded number of runs
    And every listed run carries its own costs and scores

  # Keyed by the run, not the project (2026-10-20): keyed by project, every run in a project
  # queued behind the one before it in one queue group.
  @unit
  Scenario: An experiment's ran fact is keyed by the run, not its project
    Given two workbench runs in the same project end
    When their ran facts are recorded
    Then each fact is keyed by its person and instant, so neither waits for the other
    And the same run sent twice is still one fact

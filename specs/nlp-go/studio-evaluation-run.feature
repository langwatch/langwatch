Feature: A Studio evaluation run always closes
  As a user pressing Evaluate on a workflow in the Studio
  I want the run to finish with its results, or close with the reason it could not
  So that a run never stays open at 0 of N with nothing to show

  Background:
    The engine runs the workflow over each dataset row and posts the results to
    the control plane in one batch. A run closes only when a batch carries
    finished_at or stopped_at.

    # Bindings: services/nlpgo/app/engine/evaluation_run_closes_test.go,
    # modules/workflow/contract/src/__tests__/workflow-run-permissions.unit.test.ts,
    # modules/workflow/process/src/app/__tests__/workflow-evaluation-stop.unit.test.ts and
    # modules/experiment/process/src/eventing/__tests__/experiment-run-state.projection.unit.test.ts

  @unit
  Scenario: A node that is not an evaluator never lands in the evaluations list
    Given a workflow whose end node has outputs named "status" and "score"
    And an evaluator node in the same workflow
    When the workflow is evaluated over a dataset
    Then only the evaluator node's results are posted as evaluations

  @unit
  Scenario: A refused results batch still closes the run and shows the error
    Given the control plane refuses the results batch
    When the evaluation finishes
    Then the engine posts a closing batch that stamps finished_at and stopped_at
    And the Studio is told the run failed, with the control plane's reason

  @unit
  Scenario: Stopping an evaluation closes the run as stopped
    Given an evaluation is running
    When the user presses Stop
    Then the engine posts a batch that stamps stopped_at for that run
    And the running evaluation is cancelled when the engine that receives the stop runs it
    And the Studio is told the evaluation stopped

  @unit
  Scenario: A stopped run stays stopped when a later finished batch arrives
    Given a run whose completion stamped stopped_at
    When a later batch for the same run carries only finished_at
    Then the run still reads as stopped

  @unit
  Scenario: The stop event may post the closing batch
    When the Studio sends a stop_evaluation_execution event
    Then the run key it is given may manage evaluations

  @unit
  Scenario: Stop cancels the rows on the engine that runs them, wherever it lands
    Given an evaluation streaming through one API replica to one engine replica
    When its Stop is posted through another API replica and reaches another engine replica
    Then the API replica streaming the evaluation closes its request to the engine
    And the engine running the rows cancels them

  # The engine asks the app to run a row's evaluators, and the app can be away while it restarts.
  @unit
  Scenario: An evaluator call the app never took is sent again until the app is back
    Given an app whose name does not resolve, then refuses connections, then answers that it is starting
    When a row's evaluator is called
    Then the call is sent again with growing waits, and its verdict is returned

  @unit
  Scenario: An evaluator call fails once the app stayed away too long
    Given an app that keeps refusing connections
    When every attempt was refused
    Then the evaluator fails with the refusal

  # Sending it again could run the evaluator twice and pay its model twice.
  @unit
  Scenario: An evaluator call the app may have run is not sent again
    Given an evaluator call whose connection is lost, or which a handler answered with a 503
    When the answer reaches the engine
    Then the call was sent once
    And a lost connection fails the evaluator with a sentence that says so and to run it again

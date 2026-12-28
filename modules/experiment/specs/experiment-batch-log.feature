Feature: Experiment records the SDK's batch result log
  `POST /api/evaluations/batch/log_results` answers under experiment, path, body
  limits, statuses, permission and operation id unchanged. Experiment writes the
  batch into its own run history and reports each verdict to evaluation, so
  evaluation holds no experiment run dependency (peer cut EV, step 2).

  @unit
  Scenario: The batch log door keeps its wire after the move
    Given the batch log REST family mounted by experiment
    When the declaration is read
    Then it answers POST /api/evaluations/batch/log_results at its literal address and its /api/v1 twin
    And it keeps the operation id postApiEvaluationsBatchLogResults and asks evaluations:manage

  @unit
  Scenario: An SDK batch is written into its experiment's run history and its verdicts reported to evaluation
    Given an SDK logs a batch of evaluation results
    Then the experiment is found or created, and its run is started, filled and completed in that order
    And an evaluator result carries the status the batch reported
    And each verdict is reported to evaluation's processing pipeline

  # One SDK batch of results is sized to carry one dataset row with its images
  # inline: about 267 MB unless the organization's file limit was raised.

  @unit
  Scenario: A batch of results within the organization's limit is accepted
    Given an organization that sets no file limit of its own
    When an SDK reports a batch of results smaller than one full dataset row
    Then the batch is accepted

  @unit
  Scenario: A batch of results above the organization's limit is refused by name
    Given an organization that sets no file limit of its own
    When an SDK reports a batch of results larger than one full dataset row
    Then the batch is refused as "evaluation_log_results_too_large"
    And the refusal carries the organization's limit

  @unit
  Scenario: An organization with a raised file limit reports a batch the default limit refuses
    Given an organization whose file limit was raised
    When an SDK reports a batch larger than the default limit and smaller than its own
    Then the batch is accepted

  @unit
  Scenario: The batch log route reads a body up to the largest limit any organization holds
    Given the route that receives SDK batches has no project in reach when it reads the body
    Then it reads a body up to the largest limit an organization can be raised to
    And a body past that is refused as "evaluation_log_results_too_large"

  @unit
  Scenario: An SDK verdict is reported against the trace it names
    Given an SDK logs an evaluation result that carries its own trace id
    When the batch is recorded
    Then the verdict is reported to evaluation with that trace id
    So the result filters and plots with its trace

  @unit
  Scenario: An SDK verdict without a trace is reported against its dataset row's trace
    Given an older SDK logs evaluation results with no trace id of their own
    And the dataset rows at the same index and target carry trace ids
    When the batch is recorded
    Then each verdict is reported with the trace of its row
    And a verdict with no matching row is reported with no trace

  @unit
  Scenario: An SDK verdict whose matching rows name different traces is left unlinked
    Given an older SDK logs a verdict with no trace id and no target
    And the dataset rows at its index carry different trace ids for different targets
    When the batch is recorded
    Then the verdict is reported with no trace

  @unit
  Scenario: An SDK verdict whose matching rows mix traced and untraced rows is left unlinked
    Given an older SDK logs a verdict with no trace id and no target
    And one dataset row at its index carries a trace id and another carries none
    When the batch is recorded
    Then the verdict is reported with no trace

  @unit
  Scenario: An SDK verdict with an empty or all-zero trace id is reported against its row's trace
    Given an SDK logs a verdict whose trace id is empty, or all zeros, because no span was active
    And the dataset row at the same index carries a trace id
    When the batch is recorded
    Then the verdict is reported with the trace of its row

  @unit
  Scenario: A large SDK batch matches each verdict to its row without rescanning the dataset
    Given an SDK logs thousands of dataset rows and verdicts in one batch
    When the batch is recorded
    Then each dataset row is read a bounded number of times, not once per verdict

  @unit
  Scenario: An SDK verdict whose row arrived in an earlier upload part is left unlinked
    Given an older SDK splits a batch so a verdict and its dataset row arrive in different requests
    When the part with the verdict is recorded
    Then the verdict is reported with no trace
    And it is never linked to a trace it did not name or share a request with

  # A 200 promises that the whole batch was taken. Rows of a batch are written
  # one by one, so a batch can be saved in part; the sender is then told to send
  # it again, and an SDK that never does keeps every row that was saved.

  @unit
  Scenario: A batch that cannot be saved in full is refused as retryable
    Given an SDK logs a batch that ends its run
    When one of its rows, evaluator results, verdicts or the end of its run cannot be saved
    Then the batch is refused as "experiment_results_not_saved"
    And the refusal says how many of the batch's writes were saved and how many were not

  @unit
  Scenario: Everything else in a batch is still saved when one row cannot be
    Given an SDK logs a batch that ends its run
    When one of its rows cannot be saved
    Then every other row, evaluator result and verdict is saved
    And the run is ended

  @integration
  Scenario: The sender of a batch saved in part is told to send it again
    Given a batch of which some results were not saved
    When the route answers
    Then it answers 503 with a Retry-After and the code "experiment_results_not_saved"
    And the answer carries no internal error text

  @integration
  Scenario: A batch saved in full is acknowledged
    Given a batch of which every result was saved
    When the route answers
    Then it answers 200

  @unit
  Scenario: A batch sent again after a partial save counts each result once
    Given a batch of which one row could not be saved
    When the SDK sends the same batch again
    Then the batch is accepted
    And the run holds every row and is ended
    And the rows and scores saved the first time are counted once

  @integration
  Scenario: A batch refused over a full queue backlog is saved once when it is sent again
    Given a project whose queue backlog is full
    And the refused results cannot be recorded for a later hand-off either
    When the SDK sends a batch
    Then the batch is refused as "experiment_results_not_saved"
    And the queue remembers none of the refused results
    When the backlog clears and the SDK sends the same batch again
    Then the batch is accepted
    And every row and evaluator result is stored and counted once
    And sending it a third time changes no count

  @unit
  Scenario: A row reported again with another value is still recorded
    Given a run that recorded a row
    When the SDK reports the same row with another output
    Then the run holds the new output

  @integration
  Scenario: Parallel batch posts for a new experiment slug land in one experiment
    Given an SDK posts several batch result logs in parallel for an experiment slug that does not exist yet
    When every post resolves its experiment
    Then they all resolve the same experiment
    And the project holds exactly one experiment for that slug

  @integration
  Scenario: A batch post that repeats an experiment's name moves it to the top of the experiments list
    Given an experiment the SDK already created
    And a newer experiment created after it
    When the SDK posts a batch to the older experiment with the same name and no workflow
    Then the older experiment is first on the experiments list
    And its name, slug and workflow are unchanged

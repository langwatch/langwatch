Feature: A peer's synchronous Studio event runs on the project's engine with a deadline

  A code evaluator runs its one-node graph through this call. A call to an
  engine that never answers would hold the evaluation forever, and a refusal
  that names nothing leaves the cause unknown.

  @unit
  Scenario: A synchronous Studio event carries a deadline when its caller names none
    Given a peer runs a Studio event on the project's engine without a deadline
    When the event is dispatched
    Then the engine call carries the default deadline

  @unit
  Scenario: A caller's own deadline and cancellation reach the engine call
    Given a peer runs a Studio event with its own deadline and cancellation
    When the event is dispatched
    Then the engine call carries that deadline and that cancellation

  # The engine answers a run that gets no turn in half of this time, so the
  # busy answer comes before the caller gives up.
  @integration
  Scenario: The engine is told how long the caller waits
    Given a peer runs a Studio event, with its own deadline or with none
    When the event is dispatched
    Then the request names that deadline, or the default one, in X-LangWatch-Timeout-Ms

  @unit
  Scenario: A workflow run names how long its engine call can take
    Given a workflow run whose caller names no time of its own
    When the run is sent to the engine
    Then the request names 300 seconds for the shared service
    And 900 seconds for a project's own function

  @integration
  Scenario: An engine that does not answer in time ends the run as timed out
    Given the project's engine does not answer before the deadline
    When the event is dispatched
    Then the run is refused as workflow_execution_timed_out, never answered as a success
    And the line logged names the project, the origin and the deadline

  @unit
  Scenario: An engine that cannot start logs the runtime's error type
    Given the project's function fails at start with Runtime.InvalidEntrypoint
    When the event is dispatched
    Then the run is refused as workflow_execution_failed
    And the line logged names the project, the upstream status and the error type Runtime.InvalidEntrypoint

  @unit
  Scenario: An invoke refused before the engine runs names why
    Given AWS refuses the project's function for load, or the event is over the payload limit
    When the event is dispatched
    Then the run is refused as workflow_execution_failed
    And its upstream status is 429 for the load and 413 for the size
    And the size refusal carries the event's size and the limit

  @integration
  Scenario: An engine 4xx or 5xx answer is a failure, never a success
    Given the project's engine answers HTTP 500 with the status in the Lambda prelude
    When the event is dispatched
    Then the run is refused as workflow_execution_failed

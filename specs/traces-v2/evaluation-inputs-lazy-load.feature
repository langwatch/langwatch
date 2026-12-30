Feature: Lazy-loaded evaluation inputs in the trace drawer
  As an operator inspecting an evaluation in the trace drawer
  I want the evaluator inputs loaded only when I open a specific evaluation
  So that heavy input payloads never block the verdict list or blow memory

  # The verdict list shows scores immediately, but evaluator inputs can be
  # multi-megabyte. They're fetched per-evaluation on expand, keyed by the
  # evaluation id (the ClickHouse sort key) so the read prunes granules
  # instead of scanning every evaluation the trace touches.

  @integration
  Scenario: Inputs load on demand when an evaluation is expanded
    Given a trace evaluation whose inputs were not loaded with the verdict list
    When I open that evaluation's details in the drawer
    Then the evaluator inputs are fetched for that single evaluation and shown

  @integration
  Scenario: Inputs already present are shown without an extra request
    Given a trace evaluation whose verdict list already includes its inputs
    When I open that evaluation's details in the drawer
    Then the inputs are shown without fetching them again

  @unit
  Scenario: A single evaluation's inputs can be fetched without scanning the trace
    Given an evaluation whose trace-wide inputs read is too heavy
    When the inputs are requested for that one evaluation
    Then the read is keyed by the evaluation id so it stays within memory

  @integration
  Scenario: Inputs kept only as a preview show the preview with a notice
    Given an evaluation whose inputs were too large and are kept only as a preview
    When I open that evaluation's details in the drawer
    Then I see that the inputs were too large and only a preview is kept
    And I see the preview
    And the internal stored-object marker is never shown as an input

  @integration
  Scenario: A verdict list that carries an offload marker asks for the inputs instead
    Given a trace evaluation whose verdict list carries the offload marker as its inputs
    When I open that evaluation's details in the drawer
    Then the evaluator inputs are fetched for that single evaluation and shown
    And the marker from the verdict list is never shown as an input

  @integration
  Scenario: A batch-level result shows the inputs read again from its trace
    Given a batch-level evaluation whose run stored only a preview and the item it came from
    When I open that evaluation's details in the drawer
    Then the inputs are fetched for that single evaluation and shown in full
    And when the server answers only the stored marker, I see its preview instead

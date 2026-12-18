Feature: Workbench streams every folded run result despite out-of-order delivery

  The progress fold numbers results, but distinct Redis deliveries can reach the
  API out of order. The workbench must receive each unique result before the
  run's terminal marker, even when the terminal marker arrives early.

  @integration
  Scenario: Out-of-order folded frames reach the browser in sequence
    Given a run whose target result is delivered after the next progress frame
    When the run is streamed to the workbench
    Then the target result is emitted before its progress frame

  @integration
  Scenario: Redelivered folded frames reach the browser once
    Given a run whose target result and progress frame are redelivered
    When the run is streamed to the workbench
    Then each numbered folded frame is emitted exactly once

  @integration
  Scenario: Completion waits for all earlier result frames
    Given a run whose terminal event arrives ahead of its target result and progress
    When the run is streamed to the workbench
    Then the result and progress are emitted before completion

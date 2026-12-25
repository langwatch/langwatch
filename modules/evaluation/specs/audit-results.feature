Feature: Nothing reacts to an audit result
  An audit judges again a trace that an online evaluation already judged, to check the judge. Its
  result is stored in evaluation_runs with the origin audit, and that is all: the trace was billed,
  alerted on and counted when it was first judged. ADR-245.

  # --- Reactions ---

  @unit
  Scenario: An audit result is not billed
    When an audit result is recorded
    Then the billing meter records nothing for it

  @unit
  Scenario: An audit result starts no dependent evaluation
    Given another online evaluation runs after the audited one
    When an audit result is recorded
    Then the dependent evaluation is not queued

  @unit
  Scenario: An audit result starts no automation and changes no label
    Given an automation that reacts to the audited evaluation's results
    When a passing or a failing audit result is recorded
    Then the automation does nothing, and no label is added or removed

  @unit
  Scenario: An audit result does not replace the pending match of an ordinary result
    Given an ordinary result whose match still waits
    When an audit result of the same trace is recorded
    Then the ordinary result is still matched

  @unit
  Scenario: An audit result checks no graph alert
    When an audit result is recorded
    Then no graph alert is checked for it

  @unit
  Scenario: An automation another event started is not confirmed by an audit result
    Given an automation that filters on failed evaluations
    And a trace whose only failed result is an audit
    When a match of that trace settles
    Then the audit result is not among the results the filter reads

  @unit
  Scenario: An audit result is not counted in the digest
    When a batch with an audit result and an ordinary one is recorded
    Then the digest counts the ordinary one only

  @unit
  Scenario: An audit result is no use of the product
    When an audit result is recorded
    Then no nurturing signal or evaluation day counts it

  @unit
  Scenario: An audit result assigns no topic
    Given the project's topics come from its topic evaluation
    When an audit result of that evaluation names a topic
    Then the trace keeps the topic it has

  # --- Charts ---

  @unit
  Scenario: An audit result leaves the trace's evaluation outcomes alone
    When an audit result and an ordinary one of the same trace are recorded
    Then the trace records the outcome of the ordinary one only

  @unit
  Scenario: An audit result writes no evaluation analytics row
    When an audit result is recorded, or the analytics are replayed over it
    Then evaluation_analytics gets no row for it

  @unit
  Scenario: An audit result adds nothing to the evaluation rollup
    When an audit result is recorded
    Then the per-minute rollup gets no row for it

  @unit
  Scenario: A backfill result still counts in the charts
    When a backfill result is recorded
    Then evaluation_analytics and the rollup each get a row for it, at the trace's own time

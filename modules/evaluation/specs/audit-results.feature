Feature: Nothing reacts to an audit result
  An audit judges again a trace that an online evaluation already judged, to check the judge. Its
  result never changes what anyone sees as the result of the evaluation: the trace was billed,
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

  # --- Stored results ---
  # Every reader takes its results from evaluation_runs: the trace page, its API and a shared trace,
  # filters, custom charts and the graph alerts on them, automations that confirm a match, "this
  # conversation was judged", and the earlier results a judge reads. So an audit has no row there.
  # Its event stays in the event log. The daily checks will keep its verdict in a table of their own,
  # beside the check that asked for it. That table does not exist yet, and nothing sends an audit.

  @unit
  Scenario: An audit result writes no row in evaluation_runs
    When an audit result is recorded, or the runs are replayed over it
    Then evaluation_runs gets no row for it

  @unit
  Scenario: An audit result sent under a stored result's id leaves that result alone
    Given a stored result of an online evaluation
    When an audit result with the same evaluation id is replayed
    Then the stored result and its analytics row keep their verdict and time

  # The replay above covers an audit whose event is in the log beside the stored result's. ADR-245
  # asks for an evaluation id of its own; an audit that breaks that rule still costs no event.
  @unit
  Scenario: An audit sent under a stored result's id replaces nothing in the event log
    Given a stored result of an online evaluation
    When an audit result with the same evaluation id is reported
    Then its event has an idempotency key of its own, so the log keeps both

  @unit
  Scenario: A backfill result is stored like an online one
    When a backfill result is recorded
    Then evaluation_runs gets a row for it, with the origin backfill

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

Feature: An alert on the batch results of an online evaluation
  Behind release_online_evaluations_editor, a batch-level online evaluation records a settled fact
  for each window once its judged items are in (see the evaluation module's
  online-evaluation-batch-level.feature). An alert that follows the evaluation at batch level
  fires on that fact: when the window's pass rate or average score crosses a line, when fewer
  items were judged than a line, or when the window stopped early (capped, limited or failed).
  It is a value alert whose rule carries batch.metric; it fires once per window, through the same
  delivery and incidents as a value alert, and only alerts: a batch never adds to a dataset or
  labels. ADR-263 (dev/docs/adr/263-batch-results-alerts.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a batch-level online evaluation with an email alert on its batch results

  @unit
  Scenario: A batch alert fires once when a settled window's pass rate is under its line
    Given the alert fires when the pass rate is under 90%
    When a window settles with 7 of 10 judged traces passed
    Then one email is sent for the window, with a link to the evaluation
    And the email reads the pass rate as 70% against the 90% line, over that batch's own window
    And the alert's latest check reads fired with the value 0.7

  @unit
  Scenario: A settled window delivered again sends nothing twice
    Given a window's alert was sent
    When the same settled fact is delivered again, before or after the next window
    Then no second email is sent for that window

  @unit
  Scenario: Each metric reads its value from the settled window
    When a window settles
    Then the pass rate is the passed traces over those with a pass or fail
    And the average score is the window's average score, and the judged count its judged items
    And a capped, limited or failed window reads as stopped early, a judged one does not
    And a window with no pass or fail, or no score, gives no value and fires nothing

  @unit
  Scenario: The next window resolves the open incident and fires on its own
    Given the alert fired for yesterday's window
    When today's window settles above the line
    Then yesterday's incident is resolved and nothing is sent
    And a window under the line after it fires again

  @unit
  Scenario: A late or redelivered window never resolves a later window's incident
    Given the alert fired for today's window, after yesterday's window fired
    When yesterday's window, or an older one, is delivered again
    Then today's incident stays open
    And only a window never seen before sends its own email

  @unit
  Scenario: A trigger changed while a window settles is checked as it now stands
    Given the alert was paused, or moved to another evaluation, after the window's followers were read
    When the window is checked against the alert
    Then nothing is sent

  @unit
  Scenario: One batch alert that cannot be sent never stops the others
    Given two batch alerts follow the evaluation and one of them cannot be read
    When a window settles under both lines
    Then the other alert sends its email
    And the fact is handed back to be delivered again for the one that failed

  @unit
  Scenario: A batch alert of a paused or deleted evaluation, or without the flag, fires nothing
    Given the evaluation is paused, or deleted, or release_online_evaluations_editor is off
    When a window settles under the line
    Then nothing is sent

  @unit
  Scenario: A batch alert fires for the window its evaluation's daily cap stopped
    Given the alert fires when the batch stops early
    And the evaluation's daily cap is spent until tomorrow
    When the capped window settles
    Then one email is sent for that window
    And the automations list does not show the alert as paused with its evaluation

  @unit
  Scenario: A notification that fails is tried again when the fact is delivered again
    Given the email delivery fails with an error a retry can fix
    When a window settles under the line
    Then the fact is handed back to be delivered again, with the window's incident freed
    And the next delivery sends the email once

  @unit
  Scenario: A window settled while the flag cannot be read is delivered again
    Given the project's online evaluation editor flag cannot be read for a moment
    When a window settles under the line
    Then nothing is sent and the fact is handed back to be delivered again
    When the fact is delivered again and the flag reads on
    Then the email is sent once

  @unit
  Scenario: A batch alert whose incident cannot be freed is sent on a later delivery
    Given the email for a window fails
    And freeing the window's incident fails too, so it stays open with its send pending
    When the fact is delivered again inside the two minute send lease
    Then nothing is sent and the fact is handed back again
    When the fact is delivered after the lease
    Then the email is sent once, and a later delivery sends nothing more

  @unit
  Scenario: The value alert sweep never checks a batch alert
    Given a batch alert stored as a value alert
    When the value alert sweep runs
    Then the batch alert is not checked on a timer

  @unit
  Scenario: A rollback never checks a stored batch alert on a timer
    Given a batch alert saved over an alert that had a rolling window
    When the release before batch alerts runs its value alert sweep
    Then the stored rule holds no rolling window, so that sweep leaves the alert out
    And an alert over a rolling window is still checked by it

  @unit
  Scenario: A batch alert is refused without the online evaluation it follows
    When a batch alert is saved without a monitorId, on an automation that has a graph, or by an update that unlinks its evaluation
    Then the save is refused with trigger_value_alert_rule_invalid and reason batch_without_evaluation
    And a value alert over a rolling window saves without a monitorId

  @unit
  Scenario: The view of a batch alert says it is checked when a batch settles
    When the automation view asks what happens next for a batch alert
    Then it says the alert is checked each time a batch of its evaluation settles
    And it never quotes a timer cadence

  @unit
  Scenario: The automations pipeline hands a settled window to the batch alerts
    When the evaluation's batch window settled fact reaches the automations pipeline
    Then the batch alerts read the window's counts

  @integration
  Scenario: A batch alert opens one incident per window in Postgres
    Given a batch alert stored in Postgres
    When a window settles under the line twice and the next window settles under it too
    Then two emails are sent, one per window
    And the first window's incident is resolved when the second one opens

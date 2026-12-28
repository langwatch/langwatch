Feature: Experiment runs keep no key text in their errors
  A judge or target whose provider rejects its API key answers with the provider's own
  exception, which can quote part of the key. An experiment run streams and stores that
  error, so it must hold none of the key, and a named failure carries its setup hint.

  @unit
  Scenario: A batch evaluation error is stored with its hint and no key text
    Given an experiment run whose judge provider rejects its API key
    When the evaluator's error is streamed from the workbench cell or stored, or a target's error is stored
    Then no part of the key is in the streamed event or the stored row
    And the evaluator's error carries the hint pointing at the model provider settings

  @integration
  Scenario: Batch evaluation errors stored before the fix are redacted by a background step
    Given stored experiment results whose target error or errored judge details quote a provider key
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then each leaked result gets a newer version with "[redacted]" in place of the key
    And its retention is copied unchanged, and a judge's explanation is left as it is
    And a dry run writes nothing, and a second run rewrites nothing
    And a result on its week's last millisecond, which no newer version can replace, is counted as kept

  @integration
  Scenario: The stored-error cleanup reaches tenants on a private ClickHouse instance
    Given a leaked experiment result on the shared instance
    And a leaked experiment result of an organization routed to its own private instance
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then both results read "[redacted]" in place of the key, each on its own instance

  @integration
  Scenario: The stored-error cleanup passes a tenant whose project is gone
    Given a leaked experiment result of a tenant whose project no longer exists, so no ClickHouse route reaches it
    And a leaked experiment result of a tenant that still exists
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then the step finishes, counting and naming the unreachable tenant as skipped
    And the reachable tenant's result reads "[redacted]" in place of the key

  @integration
  Scenario: A page of the stored-error cleanup reads one week from where the last page stopped
    Given a project with experiment results in several weeks, each week far larger than a page
    When the background step "experiment:redact-stored-evaluator-errors" reads the page after a key in the middle of a week
    Then ClickHouse reads a small part of that week, and nothing of the other weeks
    And page after page, every experiment result of every week is read once

  @integration
  Scenario: The stored-error cleanup passes a result already past its retention
    Given a leaked experiment result past its retention that ClickHouse has not deleted yet, so it stores no newer version of it
    And a leaked experiment result still within its retention
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then the expired result is left for retention to delete and counted as kept
    And the other result reads "[redacted]" in place of the key

  @integration
  Scenario: The stored-error cleanup deletes an expired result whose trace was erased
    Given a leaked experiment result past its retention that ClickHouse has not deleted yet
    And its trace deleted forever
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then no row of that result is left

  @integration
  Scenario: The stored-error cleanup finishes from a checkpoint stopped at an expired result
    Given a cleanup that an earlier release stopped at an expired result, with its checkpoint saved just before that result
    When the background step "experiment:redact-stored-evaluator-errors" runs again from that checkpoint
    Then the expired result is counted as kept, and the step finishes

  @integration
  Scenario: The stored-error task rewrites a result kept before its retention was raised
    Given a leaked experiment result the background step kept because it was past its retention
    And its retention was raised before ClickHouse deleted it
    When an operator runs the "experiment-redact-stored-errors" task for the project
    Then without --apply it stays as it was, and with --apply it reads "[redacted]" in place of the key
    And running the task again changes nothing

  @integration
  Scenario: The stored-error task deletes a result past its retention from ClickHouse
    Given a leaked experiment result past its retention and others within it
    When an operator runs the "experiment-redact-stored-errors" task with --delete-expired for the project
    Then ClickHouse holds no version of the expired result, and every other result as it was

  @integration
  Scenario: Deleting an expired version of a result leaves its retained version
    Given one experiment result with an expired version and one within its retention, stored in the same week
    When the task's delete names both
    Then only the expired version is gone

  @integration
  Scenario: The stored-error task keeps an expired result on its week's edge until a clean version exists
    Given an expired leaked experiment result on its week's last millisecond
    When an operator runs the "experiment-redact-stored-errors" task with --delete-expired for the project
    Then the result stays, counted as on its week's edge
    And once a newer version without a key is stored, the same command deletes the leaked one and keeps the newer

  @integration
  Scenario: A run with an expired result the stored-error cleanup kept still opens and lists
    Given a leaked experiment result past its retention that ClickHouse has not deleted yet
    When the background step "experiment:redact-stored-evaluator-errors" has finished and kept it
    Then the experiment's run opens with all its results and is listed, with the error text as it was stored

  @integration
  Scenario: The stored-error cleanup's newer version keeps every other column of the row
    Given a leaked experiment result with every column filled
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then the result's newer version differs from it only in its error texts and its version

  @integration
  Scenario: The stored-error cleanup rewrites an error text larger than a request URL may carry
    Given a leaked experiment result whose error text is over a megabyte long
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then the result gets a newer version with "[redacted]" in place of the key and the rest of the text unchanged

  @integration
  Scenario: A result erased while the cleanup rewrites it stays erased
    Given a leaked experiment result of a trace
    And the trace is erased while the cleanup inserts the result's newer version, so the delete misses it
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then the cleanup finds the trace erased once the page is written, and deletes the result
    And no row of that result is left
    And a judge's result, which has no trace of its own, goes with the trace of its cell's target

  @integration
  Scenario: Erasing an older result's trace leaves a newer result of another trace
    Given a leaked target result of one trace, and in a later week a newer version of it of another trace, or of none
    And the older result's trace is erased
    When the background step "experiment:redact-stored-evaluator-errors" runs
    Then no version of the older trace is left
    And the newer result is left as it is

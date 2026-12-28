Feature: Scenario runs keep no key text in their errors
  A scenario run's own error, its reasoning and its judges' errors can quote the provider's exception, which
  can include part of an API key. A stored run holds none of the key, and a judge's named
  failure carries its setup hint.

  @unit
  Scenario: A scenario run's judge error is stored with its hint and no key text
    Given a scenario run whose error, reasoning and judge's error quote a provider key
    When the run's finished or evaluated event is recorded and folded into the stored run
    Then neither the finished event nor the stored run holds any part of the key
    And the judge's error starts with the hint pointing at the model provider settings
    And a passing judge's explanation is stored as it was sent

  @unit
  Scenario: A key the scenario child prints is logged redacted, even when split across output chunks
    Given a scenario child whose own log line quotes a provider key, split across two output chunks
    When the supervisor logs the child's output by line
    Then the logged line holds "[redacted]" in place of the key

  @unit
  Scenario: A line the scenario child did not write through our logger is logged by its length
    Given a scenario child that prints prose, another program's JSON or half an answer
    When the supervisor logs the child's output by line
    Then the log holds the length of the line and none of its text
    And a line longer than the cap is logged by its whole length
    And reading a line takes time in proportion to its length, so one long unbroken line does not stall the supervisor

  @unit
  Scenario: A crash the scenario child prints keeps its type, its code and its call sites
    Given a scenario child that prints an error with its stack
    When the supervisor logs the child's output by line
    Then the log holds the error's type, its code and the places in our files
    And the error's sentence is not in the log

  @unit
  Scenario: A scenario child that exits with an error is logged without what it printed
    Given a scenario child that prints text on both streams and exits with a code
    When the supervisor logs the exit
    Then the log holds the exit code and how much the child wrote
    And the run's own error still holds what the child printed

  @integration
  Scenario: Scenario errors stored before the fix are redacted by a background step
    Given stored scenario runs whose error, reasoning or errored judge details quote a provider key
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then each leaked run gets a newer version with "[redacted]" in place of the key
    And its retention is copied unchanged, and a passing judge's explanation is left as it is
    And a dry run writes nothing, and a second run rewrites nothing

  @integration
  Scenario: The stored-error cleanup reaches tenants on a private ClickHouse instance
    Given a leaked scenario run on the shared instance
    And a leaked scenario run of an organization routed to its own private instance
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then both runs read "[redacted]" in place of the key, each on its own instance

  @integration
  Scenario: The stored-error cleanup passes a tenant whose project is gone
    Given a leaked scenario run of a tenant whose project no longer exists, so no ClickHouse route reaches it
    And a leaked scenario run of a tenant that still exists
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the step finishes, counting and naming the unreachable tenant as skipped
    And the reachable tenant's run reads "[redacted]" in place of the key

  @integration
  Scenario: A page of the stored-error cleanup reads one week from where the last page stopped
    Given a project with scenario runs in several weeks, each week far larger than a page
    When the background step "scenario:redact-stored-evaluator-errors" reads the page after a key in the middle of a week
    Then ClickHouse reads a small part of that week, and nothing of the other weeks
    And page after page, every scenario run of every week is read once

  @integration
  Scenario: The stored-error cleanup redacts a run's newest version in each week it is stored in
    Given a leaked scenario run stored in two weeks, a newer version in the later one
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the newest version of each week reads "[redacted]" in place of the key
    And a version whose copy would tie with another week's version is left as it is and counted as kept

  @integration
  Scenario: The stored-error cleanup passes a run already past its retention
    Given a leaked scenario run past its retention that ClickHouse has not deleted yet, so it stores no newer version of it
    And a leaked scenario run still within its retention
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the expired run is left for retention to delete and counted as kept
    And the other run reads "[redacted]" in place of the key

  @integration
  Scenario: The stored-error task rewrites a run kept before its retention was raised
    Given a leaked scenario run the background step kept because it was past its retention
    And its retention was raised before ClickHouse deleted it
    When an operator runs the "scenario-redact-stored-errors" task for the project
    Then without --apply it stays as it was, and with --apply it reads "[redacted]" in place of the key
    And running the task again changes nothing

  @integration
  Scenario: The stored-error task deletes a run past its retention from ClickHouse
    Given a leaked scenario run past its retention and one within it
    When an operator runs the "scenario-redact-stored-errors" task with --delete-expired for the project
    Then ClickHouse holds no version of the expired run, and the other run as it was

  @integration
  Scenario: Deleting an expired version of a run leaves its retained version
    Given one scenario run with an expired version and one within its retention, stored in the same week
    When the task's delete names both
    Then only the expired version is gone

  @integration
  Scenario: A run the stored-error cleanup kept still opens and lists
    Given a leaked scenario run past its retention that ClickHouse has not deleted yet
    When the background step "scenario:redact-stored-evaluator-errors" has finished and kept it
    Then the run opens by its id and is listed in its set, with the error text as it was stored

  @integration
  Scenario: The stored-error cleanup's newer version keeps every other column of the row
    Given a leaked scenario run with every column filled
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the run's newer version differs from it only in its error texts and its version

  @integration
  Scenario: The stored-error cleanup rewrites an error text larger than a request URL may carry
    Given a leaked scenario run whose error text is over a megabyte long
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the run gets a newer version with "[redacted]" in place of the key and the rest of the text unchanged

  @integration
  Scenario: A run erased while the cleanup rewrites it stays erased
    Given a leaked scenario run of a trace
    And the trace is erased while the cleanup inserts the run's newer version, so the delete misses it
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the cleanup finds the trace erased once the page is written, and deletes the run
    And no row of that run is left

  @unit
  Scenario: A run folded from a state read before the cleanup stores no key text
    Given a scenario run state read before the cleanup, whose error quotes a provider key
    When a later event of the run folds onto that state
    Then the version it stores holds "[redacted]" in place of the key

  @integration
  Scenario: A run a newer writer replaced while the cleanup wrote it is read again
    Given a leaked scenario run
    And another writer stores a newer version still quoting the key just after the cleanup's copy
    When the background step "scenario:redact-stored-evaluator-errors" runs
    Then the cleanup reads the run again and redacts that newer version

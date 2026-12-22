Feature: An online evaluation stops judging for the day once it reaches its daily cap
  Behind release_online_evaluations_editor, a monitor with a dailyCapUsd holds part of its daily
  budget before each judge call and stops judging when the next call would pass the cap. The
  spend lives in a Redis counter per monitor and UTC day, in nano-USD: the spent total, the calls
  that spent, and the holds of calls in flight. A hold is the mean cost of the day's calls so far
  (zero before the first one). A settled call adds its cost once, keyed by its cost id, and drops
  its hold; a call that fails drops its hold and adds nothing. A run past the cap is a reported
  skip with reason daily_cap_reached. The first refusal of the day by spend alone at a given cap
  and monitor revision records one online_evaluation_capped fact; the monitor module marks the
  monitor capped until the next UTC midnight, so the monitor read can say "Capped until tomorrow". The day is the UTC day, so the
  cap resets at 00:00 UTC with no job. The Cost rows stay the source of truth: a counter that is
  missing is seeded from the cost rows of the monitor's runs held that day before the next hold. Runs by hand
  (re-score, run evaluator, test runs) never pass through here, guardrail checks are not capped,
  and a backfill will carry its own confirmed amount. ADR-241
  (dev/docs/adr/241-online-evaluation-daily-cap.md).

  Background:
    Given a project with release_online_evaluations_editor on
    And a monitor with a daily cap of 1.00 USD

  @unit
  Scenario: A run under the cap is judged and its cost counted
    Given the monitor spent 0.40 USD today over 4 calls
    When a trace is evaluated and the judge call costs 0.10 USD
    Then the call is judged
    And the monitor's spend today reads 0.50 USD over 5 calls
    And no hold is left behind

  @unit
  Scenario: A run that would pass the cap is skipped as daily_cap_reached
    Given the monitor spent 0.95 USD today over 5 calls
    When a trace is evaluated
    Then the judge is not called
    And the run is reported as skipped because the daily cap was reached

  @unit @regression
  Scenario: A trace skipped by the daily cap is not a billable event
    Given an online evaluation result reported as skipped because the daily cap was reached
    When the billable events meter reads it
    Then it records no billable event
    And a result the same monitor judged that day is still billed

  @unit
  Scenario: The first refusal of the day records one capped fact
    Given the monitor spent 1.00 USD today over 10 calls
    When two traces are evaluated one after the other
    Then both runs are skipped as daily_cap_reached
    And one online_evaluation_capped fact is recorded for the monitor and the day
    And the fact says the monitor runs again at the next 00:00 UTC

  @unit
  Scenario: A capped fact that could not be recorded is claimed again by the next refusal
    Given the monitor spent 1.00 USD today over 10 calls
    And recording the capped fact fails once
    When two traces are evaluated one after the other
    Then the second refusal records the capped fact

  @integration
  Scenario: Raising the cap lets the monitor record a new capped fact that day
    Given the monitor was capped today at 1.00 USD
    When its cap is raised to 2.00 USD and it reaches the new cap
    Then a second online_evaluation_capped fact is claimed for the new cap

  @integration
  Scenario: Two workers holding at once cannot both spend the last of the budget
    Given the monitor spent 0.80 USD today over 4 calls
    When two workers hold for a call at the same moment
    Then one hold is granted and the other is refused

  @unit
  Scenario: A judge call that fails drops its hold and counts nothing
    Given the monitor spent 0.40 USD today over 4 calls
    When a trace is evaluated and the judge call throws
    Then the hold is dropped
    And the monitor's spend today still reads 0.40 USD

  @integration
  Scenario: A retried run counts its cost once
    Given a judge call settled with cost id "evaluation-cost:a"
    When the same cost id settles again
    Then the monitor's spend today counts it once

  @integration
  Scenario: A hold whose worker died lapses
    Given a hold taken 16 minutes ago that was never settled
    When the next call holds
    Then the stale hold is dropped and no longer counts against the cap

  @integration
  Scenario: The day rolls over at 00:00 UTC
    Given the monitor reached its cap on 2026-12-13 UTC
    When a trace is evaluated at 00:00 UTC on 2026-12-14
    Then the hold is granted against a fresh day

  @integration
  Scenario: A missing counter is seeded from the day's cost rows
    Given the monitor's counter for today is missing
    And the cost rows of the monitor's runs held today add up to 0.95 USD over 5 calls
    When a trace is evaluated
    Then the counter starts from 0.95 USD
    And the run is skipped as daily_cap_reached

  @integration
  Scenario: A run held before midnight counts toward the day it was held
    Given a run held its budget at 23:59:59 UTC on 2026-12-13
    When its judge call settles at 00:00:05 UTC on 2026-12-14 for 0.60 USD
    Then the 2026-12-13 counter counts the 0.60 USD
    And the 2026-12-14 counter seeded after it starts from 0.00 USD
    And a 2026-12-13 counter seeded again starts from 0.60 USD

  @integration
  Scenario: A call that settles while the counter is missing is counted by the next seed
    Given the monitor's counter for today was lost
    And two calls settled 0.20 USD and 0.30 USD before it was seeded again
    And the seed read the first call's cost row but not the second's
    When the counter is seeded
    Then both calls count once

  @integration
  Scenario: A retried run is not counted twice after the counter was seeded again
    Given a run settled 0.40 USD within the last hour
    And the counter was lost and seeded again from the cost rows
    When the run is retried with the cap at 0.40 USD
    Then the hold is granted and holds nothing
    And its cost is still counted once

  @integration
  Scenario: A seed that lost its staged ids writes nothing
    Given a seed staged the ids of the cost rows it read
    And the staged ids lapsed before the seed ran
    When the seed runs
    Then it writes no counter
    And the next hold seeds the counter again

  @unit
  Scenario: A judge that spends nothing never reaches the cap
    Given a code evaluator that reports no cost
    When 100 traces are evaluated
    Then every run is judged

  @unit
  Scenario: A monitor without a cap reads no counter
    Given a monitor with no daily cap
    When a trace is evaluated
    Then the call is judged
    And no spend counter is read

  @unit
  Scenario: Without the flag a cap is not enforced
    Given the project has release_online_evaluations_editor off
    And the monitor spent 1.00 USD today over 10 calls
    When a trace is evaluated
    Then the call is judged

  @unit
  Scenario: A guardrail check is not capped
    Given the monitor spent 1.00 USD today over 10 calls
    When a guardrail run is evaluated
    Then the call is judged
    And no spend counter is read

  @unit
  Scenario: A counter that cannot be reached lets the run through
    Given the spend counter cannot be reached
    When a trace is evaluated
    Then the call is judged
    And the failure is logged

  @unit
  Scenario: A run refused only by calls in flight records no capped fact
    Given the monitor spent 0.80 USD today over 4 calls
    And another call holds 0.20 USD of the budget
    When a trace is evaluated
    Then the run is a reported skip with reason daily_cap_reached
    And no online_evaluation_capped fact is recorded

  @unit
  Scenario: Restoring an earlier cap records the capped fact again
    Given the monitor recorded a capped fact at a cap of 1.00 USD
    And its cap was raised to 2.00 USD and set back to 1.00 USD
    When the next run is refused
    Then a second online_evaluation_capped fact is recorded for the new monitor revision

  @integration
  Scenario: A retried run whose cost was already counted is not refused
    Given a run's judge call settled and brought the spend to the cap
    And storing its result failed, so the run is retried
    When the retried run holds
    Then the hold is granted and holds nothing
    And its cost is still counted once

  @integration
  Scenario: A capped fact claim whose worker died is claimed again
    Given a worker claimed the capped fact and died before recording it
    When the claim's 5 minutes pass and the next run is refused
    Then that run claims the fact and records it

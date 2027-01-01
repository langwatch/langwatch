Feature: Online evaluations spend within the gateway's budgets
  Behind release_online_evaluations_editor, an online evaluation asks the gateway before each judge
  call whether its daily cap and the project's, team's and organization's blocking budgets have room
  (modules/gateway/specs/online-evaluation-budget-check.feature). The spend row the call already
  writes names the evaluation and charges all of them, so evaluation keeps no spend counter of its
  own. Nothing is reserved: calls already running when a limit is reached finish and are charged, so
  a day can end past its cap by what those calls and the ones started before the last spend was read
  cost. The day is the UTC day. A guardrail is
  charged and never stopped. A stopped run is a reported skip with one reason, and the evaluation
  starts again by itself once there is room. ADR-275
  (dev/docs/adr/275-online-evaluation-spend-is-checked-and-charged-on-the-gateway-ledger.md).

  Background:
    Given a project with release_online_evaluations_editor on

  @unit
  Scenario Outline: A judge call's spend row names the online evaluation it was made for
    Given an online evaluation judged by <engine>
    When it judges one trace
    Then the call's usage is reported to the spend ledger with the evaluation's id and name

    Examples:
      | engine                       |
      | an LLM judge                 |
      | LangWatch Instant            |
      | an evaluator on langevals    |
      | a workflow with an LLM node  |
      | the PII model                |

  @unit
  Scenario: An online evaluation with room is judged
    Given the gateway answers that the evaluation may run
    When a trace is evaluated
    Then the judge is called
    And the gateway was asked for the evaluation's id, its daily cap and its judge's model

  @unit
  Scenario: A run past the daily cap is skipped as daily_cap_reached
    Given the evaluation's daily cap is spent
    When a trace is evaluated
    Then the judge is not called
    And the run is a reported skip with reason daily_cap_reached that says it evaluates again from 00:00 UTC

  @unit
  Scenario: A run past a budget is skipped as budget_exceeded
    Given the organization's blocking budget is spent
    When a trace is evaluated
    Then the judge is not called
    And the run is a reported skip with reason budget_exceeded, naming the budget and when it resets

  @unit
  Scenario: Calls already running when the cap is reached are judged and charged
    Given two traces are being judged when the evaluation's daily cap is reached
    When a third trace is evaluated
    Then the third run is a reported skip with reason daily_cap_reached
    And the first two are judged and charged

  @unit @regression
  Scenario: A trace skipped by a spend limit is not a billable event
    Given an online evaluation result reported as skipped because the daily cap or a budget was reached
    When the billable events meter reads it
    Then it records no billable event
    And a result the same evaluation judged that day is still billed

  @unit
  Scenario: A stopped evaluation records one stop
    Given the evaluation's daily cap is spent
    When two traces are evaluated one after the other
    Then both runs are skipped
    And one online_evaluation_capped fact is recorded, saying the evaluation runs again at 00:00 UTC

  @unit
  Scenario: A stop by a budget names the budget
    Given the organization's blocking budget is spent
    When a trace is evaluated
    Then the recorded fact names the budget and its limit

  @unit
  Scenario: A stop by a monthly budget lasts until the budget resets
    Given a monthly budget that is spent on 13 December
    When a trace is evaluated
    Then the recorded fact says the evaluation runs again on 1 January at 00:00 UTC
    But a budget that never resets by itself marks the evaluation until the end of the UTC day, and again the next day

  @unit
  Scenario: A budget spent twice in one day marks the evaluation twice
    Given an hourly budget stopped the evaluation until 11:00
    When the same budget is spent again at 11:30
    Then a second stop is recorded, until 12:00

  @unit
  Scenario: A stop is not recorded again while the evaluation reads as stopped
    Given the evaluation is marked stopped by its daily cap or a budget
    When more traces are stopped by that limit
    Then no further stop is recorded

  @unit
  Scenario: A stop whose mark was cleared by a late resume is recorded again
    Given the evaluation's daily cap stopped it and its mark was then cleared
    When a trace is stopped by the cap a minute later
    Then the stop is recorded again

  @unit
  Scenario: Stops of one minute are one event, and a later stop is another
    Given an evaluation stopped by its daily cap or a budget at 10:30
    When the same stop is sent again within that minute, and once more at 11:30
    Then the first two share one event key
    And the stop at 11:30 has its own

  @unit
  Scenario: A stop that could not be recorded is recorded by the next stopped run
    Given the evaluation's daily cap is spent
    And recording the stop fails once
    When two traces are evaluated one after the other
    Then the second run records the stop

  @unit
  Scenario: Setting the cap again records the stop again
    Given the evaluation was stopped by its daily cap today
    When the evaluation is saved again and the next run is stopped
    Then a second stop is recorded for the new revision

  @unit
  Scenario: A raised budget starts the evaluation again by itself
    Given an evaluation stopped by a budget
    When the gateway answers that it may run again
    Then the next trace is judged

  @unit
  Scenario: An evaluation let through again stops reading as stopped
    Given an evaluation marked stopped until 00:00 UTC by a budget that was then raised
    When one trace is let through, by any process, and a reading taken now still has room
    Then one online_evaluation_resumed fact is recorded for the mark it carried

  @unit
  Scenario: A reading from before the stop does not end it
    Given an evaluation marked stopped until 00:00 UTC
    When a kept reading has room and a reading taken now says the budget is spent
    Then the trace is skipped
    And no online_evaluation_resumed fact is recorded

  @unit
  Scenario: A stop is ended only when the budgets of every model have room now
    Given an evaluation marked stopped until 00:00 UTC, whose work calls two models
    When the kept readings have room and a reading taken now says one model's budget is spent
    Then the work is stopped
    And no online_evaluation_resumed fact is recorded

  @unit
  Scenario: A budget that ends sooner takes over a longer stop
    Given an evaluation marked stopped until next month by a budget that was then raised
    When a trace is stopped by the evaluation's own daily cap, and a reading taken now says so too
    Then one stop until 00:00 UTC is recorded, which names the mark it takes over
    And no online_evaluation_resumed fact is recorded, since the two could arrive in either order
    But when the reading taken now still names next month, no stop is recorded

  @unit
  Scenario: A shorter stop that was not recorded leaves the longer one
    Given an evaluation marked stopped until next month by a budget that was then raised
    When its own daily cap stops a trace and that stop fails to be recorded
    Then the trace is skipped, and the evaluation still reads as marked
    But the next stopped trace records the stop until 00:00 UTC

  @unit
  Scenario: A budget that could not be read ends no longer stop
    Given an evaluation marked stopped until next month
    When its daily cap is spent and another of its limits cannot be read
    Then the trace is skipped
    And neither a resume nor a stop until 00:00 UTC is recorded

  @unit
  Scenario: A run of an earlier version leaves the stop as it is
    Given an evaluation whose daily cap is spent
    When a run of an earlier version of its evaluator is asked for
    Then the run is skipped
    And no resume and no stop is recorded, as the current version may stand otherwise

  @unit
  Scenario: Of two models' spent budgets the one that lasts longest is the stop
    Given an evaluation whose work calls two models, each with a spent budget
    When its budgets are asked
    Then the stop is the one that resets last, and one that never resets lasts longest

  @unit
  Scenario: An evaluation no limit can stop does not stay marked as stopped
    Given an evaluation marked stopped until next month
    When it is switched to a check that calls no model, a query or a guardrail, or the editor is turned off
    Then its next run is judged without asking the gateway
    And one online_evaluation_resumed fact is recorded for the mark it carried
    But a backfilled trace, or a run of an earlier version, records none

  @unit
  Scenario: A check that leaves out the judge's model ends no stop
    Given an evaluation marked stopped by a budget limited to its judge's provider
    When the check before a batch page, which names no model, lets the page through
    Then no online_evaluation_resumed fact is recorded

  @unit
  Scenario: A batch run's check before a page leaves out the judge's model
    When a batch window asks before each page
    Then every ask says that it leaves a budget out

  @unit
  Scenario: A check that calls no model is never stopped
    Given the organization's blocking budget is spent
    When a built-in check that follows fixed rules is evaluated
    Then it runs without asking the gateway

  @unit
  Scenario: An online evaluation naming a retired evaluator counts toward the caps and budgets
    Given the organization's blocking budget is spent
    When an online evaluation that names "lingua/language_detection" is evaluated
    Then it is stopped like any other check that calls a model

  @unit
  Scenario: A judge saved without a model is stopped by the budgets of the project's model
    Given an LLM judge saved without a model, as a moved check that ran on the project's model is
    And a spent budget limited to the provider of the project's model
    When a trace is evaluated
    Then the judge is not called

  @unit
  Scenario: A moved check is budgeted on the model of the project's own provider it asks
    Given a moved check saved without a model
    And a project whose default model cannot be called, with a provider of its own
    When its budgets are asked for before it runs
    Then they are asked for the model of that provider
    But a judge a member wrote is asked for on the project's default model

  @unit
  Scenario: A guardrail's call names the online evaluation it is made for
    When a guardrail runs through the gateway or the evaluate route
    Then its run names the online evaluation, whose day it is charged to
    But an evaluate call that is not a guardrail names none

  @unit
  Scenario: A guardrail is charged but never stopped
    Given the organization's blocking budget is spent
    When a guardrail is evaluated
    Then it is judged without asking the gateway

  @unit
  Scenario: Without the flag no limit is enforced
    Given the project has release_online_evaluations_editor off
    And the evaluation's daily cap is spent
    When a trace is evaluated
    Then it is judged without asking the gateway

  @unit
  Scenario: A gateway that cannot answer lets the run through
    Given the gateway cannot be asked
    When a trace is evaluated
    Then it is judged
    And the failure is logged

  @integration
  Scenario: The previous release's daily cap can still be seeded after a rollback
    Given an online evaluation's run was judged by this release
    When its cost row is read
    Then the row names the UTC day the run started, which the previous release seeds its counter from

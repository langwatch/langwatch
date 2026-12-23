Feature: Online evaluations spend within the gateway's budgets
  Behind release_online_evaluations_editor, an online evaluation reserves each judge call against
  its daily cap and its project, team and organization budgets, and its ledger row charges them.
  The daily cap is a UTC day bucket on the same ledger (ADR-275).

  Background:
    Given a project with release_online_evaluations_editor on

  @integration
  Scenario Outline: One judge call is one ledger row charged to every budget
    Given an online evaluation judged by <engine>
    When it judges one trace
    Then the ledger holds one row for the call, naming the online evaluation and the project's online evaluations key
    And the daily cap, project, team and organization budgets each rise by that row's cost once

    Examples:
      | engine                      |
      | an LLM judge                |
      | a LangWatch model           |
      | an evaluator on langevals   |
      | a workflow with an LLM node |

  @integration
  Scenario: A burst on a new day cannot pass the daily cap
    Given a daily cap of 1.00 USD and nothing spent today
    When 100 traces of 0.05 USD each are judged at once
    Then at most 1.00 USD is spent

  @unit
  Scenario: An engine with no known price runs one call at a time until it has one
    Given a daily cap and an engine whose price is not known
    When two traces are judged at once
    Then the second waits for the first to settle

  @unit
  Scenario: A run refused only by calls in flight is tried again
    Given the cap has room but calls in flight hold it
    When a trace is judged
    Then the run is retried later, not skipped

  @unit
  Scenario: A spent organization budget skips the run and says so
    Given the organization's budget is spent
    When a trace is judged
    Then the judge is not called
    And the run is a reported skip with reason budget_exceeded, naming the budget and when it resets
    And it counts toward neither the error rate nor billing

  @integration
  Scenario: A stopped evaluation is marked once
    Given the organization's budget is spent
    When 100 traces are judged
    Then the online evaluation reads as stopped by that budget until it resets
    And one stop fact is recorded

  @integration
  Scenario: Raising the budget starts the evaluation again
    Given an online evaluation stopped by a budget
    When the budget is raised and the next trace arrives
    Then it is judged and no longer reads as stopped

  @unit
  Scenario: A guardrail is charged but never stopped
    Given the organization's budget is spent
    When a guardrail is evaluated
    Then it is judged and its cost is charged to the budget

  @unit
  Scenario: A judge call that spends nothing leaves nothing held
    When a trace's judge call fails before the provider answers
    Then no budget holds or rises by its price

  @integration
  Scenario: A cap set at noon counts the morning
    Given an online evaluation without a cap spent 0.80 USD this morning
    When a daily cap of 0.50 USD is set
    Then the next trace is skipped as daily_cap_reached

  @integration
  Scenario: The upgrade carries today's spend over
    Given the previous release judged 0.70 USD today for a capped online evaluation
    When the upgrade step runs twice
    Then the cap's bucket stands at 0.70 USD

  @integration
  Scenario: An install without a gateway service behaves the same
    Given no gateway service is running
    When a trace is judged past its daily cap
    Then it is skipped as daily_cap_reached

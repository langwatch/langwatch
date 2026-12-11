@lwql @authz
Feature: The gateway spend datasets are scoped to the viewer's own personal keys

  As a member reading gateway spend through LangWatchQL
  I want the gateway spend datasets to show shared keys' spend and my own personal keys' spend
  So that analytics agrees with what the Gateway screens show me

  gateway_request_spend, gateway_budget_ledger and gateway_budget_totals hold every key's usage,
  and ClickHouse holds no key owner. So before a run reads one of them, analytics asks the
  gateway, through its API, which keys and budgets are personal to someone other than the reader:
  the same rule the Gateway screens and the PostgreSQL views apply, a mark or a principal on the
  key, or an unmarked key whose creator's account is gone. The run's rewrite then leaves those
  keys out of the request spend and the ledger, and those budgets out of the ledger and the
  totals, the same way member windows narrow an aggregate. A reader holding
  virtualKeys:viewOtherPersonal at the organization gets no filter. A run with no person behind
  it, such as a project credential's, reads only shared keys' spend. If the gateway cannot
  answer, the run is refused; it never reads the datasets unfiltered.
  Budget totals of a shared budget still sum every key charged to it.
  See modules/gateway/specs/gateway-budget-service.feature for the rule itself.

  Background:
    Given a project whose gateway spend ran through a shared key, ana's personal key and ben's personal key
    And a shared budget charged by all three, and a budget on each personal key

  @integration
  Scenario: A member reads shared-key gateway spend but not another member's personal-key spend
    When carl, a member with no personal key, reads gateway_request_spend, gateway_budget_ledger and gateway_budget_totals
    Then he reads the shared key's requests, its ledger rows and the shared budget's totals
    And none of ana's or ben's personal-key requests, ledger rows or budget totals
    And the gateway is asked as carl, at the project's organization

  @integration
  Scenario: A personal key's owner reads their own personal-key gateway spend
    When ana reads each of the three datasets
    Then she reads her own key's requests, ledger rows and budget totals beside the shared ones
    And none of ben's

  @integration
  Scenario: A member holding virtualKeys:viewOtherPersonal at the organization reads all gateway spend
    When dora, who holds virtualKeys:viewOtherPersonal at the organization, reads each of the three datasets
    Then she reads every request, ledger row and budget total

  @integration
  Scenario: A run with no person behind it reads only shared-key gateway spend
    When an API key acting for no user, without virtualKeys:viewOtherPersonal, reads each of the three datasets
    Then it reads the shared key's requests, its ledger rows and the shared budget's totals
    And none of ana's or ben's personal-key requests, ledger rows or budget totals
    And the gateway is asked as that key, acting for no one

  @unit @integration
  Scenario: A failed lookup of whose keys are personal refuses the run
    Given the gateway, or the read of a project's organization, cannot answer
    When a member reads any of the three datasets
    Then the run is refused as lwql_unavailable, retryable, and nothing is read
    And a run with no gateway bound to ask is refused the same way

  @unit
  Scenario: Each gateway spend dataset leaves out the hidden keys or budgets it names
    Given the gateway hides some keys and some budgets from the reader
    Then gateway_request_spend leaves out the hidden keys
    And gateway_budget_ledger leaves out the hidden keys and the hidden budgets
    And gateway_budget_totals leaves out the hidden budgets
    And every reference to a dataset is filtered, beside an aggregate's member window when there is one
    And a WITH named like a filtered dataset, or FINAL on one, is refused
    And with nothing hidden, the statement runs as written

  @unit
  Scenario: A run reading no gateway spend dataset asks nothing
    When a run reads none of the three datasets
    Then the gateway is not asked and no filter is added

  @unit
  Scenario: A run reads gateway spend as its member, its API key, or no one
    When a member runs a statement reading gateway spend
    Then the gateway is asked as that member
    When an API key runs one
    Then it is asked as that key, acting for its user if it has one
    When a run names no reader
    Then it is asked as a project key, which is no one

  @unit
  Scenario: An aggregate keeps its reader only when every project names the same one
    Given a run over several projects
    When every project's protections name the same reader
    Then the run reads gateway spend as that reader
    When they name different readers, or one names none
    Then the run reads it as no one

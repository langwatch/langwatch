Feature: Platform calls on stored provider credentials land on the spend ledger
  LangWatch itself calls models with an organization's stored model provider
  credentials: evaluators, topic clustering embeddings and naming, decision
  models. Each call's usage lands on the gateway spend ledger under its project,
  team, organization and provider row, rated against the model registry, so the
  provider bill, the ledger and the budgets agree (ADR-193).

  @unit
  Scenario: A platform call on stored provider credentials lands on the ledger and debits its budgets
    Given a project in a team of an organization with a stored OpenAI provider
    When langevals reports that a call used 1,000,000 input tokens of openai/text-embedding-3-large
    Then the registry rates those tokens
    And one confirmed outcome lands with the project, team, organization and provider row
    And it names no virtual key, so every project, team and organization budget it falls under is debited

  @unit
  Scenario: A platform call that names no provider row is attributed to the row serving its model
    Given a platform call whose caller did not name the provider row
    When its usage is recorded
    Then it is attributed to the stored row serving its model for the project
    And with no such row, to the project's execution row for the provider

  @unit
  Scenario: A platform call for a project with no team is reported, not written half attributed
    Given a platform call for a project that no longer resolves to a team
    When its usage is recorded
    Then nothing is written to the ledger
    And the answer says the usage was unattributed

  @unit
  Scenario: An evaluator entry reports the provider usage of its model calls
    Given an evaluator whose entry calls its judge model, retries included
    When the entry finishes, whether processed, skipped or failed
    Then its result carries the usage of every call, summed per model
    And the platform writes it to the ledger keyed by the evaluation's idempotency key and model

  @unit
  Scenario: A topic clustering run reports the provider usage of its embeddings
    Given a clustering request that embeds its traces and names its topics
    When it answers
    Then the answer carries the embedding and naming usage, summed per model
    And the platform writes it to the ledger as topic_clustering spend

  @unit
  Scenario: A retried topic clustering page reports its provider usage under the same request id
    Given a clustering page of an outbox run that langevals answered
    When the page is retried and langevals answers again
    Then both reports carry the request id of that run and page
    And the ledger keeps one row for it

  @unit
  Scenario: A ledger that cannot take the usage never fails the evaluation
    Given the spend pipeline refuses the usage
    When an evaluation answers with a verdict
    Then the verdict is returned unchanged
    And a refusal is logged with every figure it carried, and a write that throws is handed to the worker to retry (modules/evaluation/specs/evaluation-provider-spend.feature)

  @unit
  Scenario: A platform feature or playground call through the execution proxy lands on the ledger
    Given a LangWatch feature or the prompt playground calling a model on stored credentials through nlpgo
    When the provider answers, generated or streamed
    Then its usage lands on the ledger under the project and provider row
    And the provider's response id keys the row

  @unit
  Scenario: A judge call is charged to the provider row it runs on
    Given a project with two rows of one provider, the second listing the judge's model
    When the judge is called
    Then its spend is charged to the second row, as the budget check reads it

  @unit
  Scenario: A platform call's hour-long cache writes land on the ledger apart
    Given a Claude call whose usage breakdown reports hour-long cache writes
    When its usage lands on the ledger
    Then the hour-long writes are counted as cache_creation_1h_tokens, inside the cache writes
    And a call with only five-minute writes, or no breakdown, counts none

  @unit
  Scenario: A studio workflow's LLM nodes on stored credentials land on the ledger
    Given a studio workflow whose LLM node runs on the project's stored provider credentials
    When the engine reports the node's token usage on a streamed run, an evaluated row or a synchronous answer
    Then that usage lands on the ledger as workflow spend under the project and the node's model
    And its request id names the trace, workflow, node and model, so a repeat is one row
    And cached prompt tokens are counted apart from the fresh input tokens

  @unit
  Scenario: A usage write stored before its answer was lost is one row when the hand-off replays it
    Given an evaluation's langevals usage or an own decision model's usage written to the ledger
    And the write stored its row but the caller saw an error, so it handed the usage off
    When the hand-off replays the same usage under its request id, more than once
    Then the ledger holds one row for that request id
    And its cost is counted once in the request type's total and debited from its budget once

  @unit
  Scenario: An evaluated studio row reports its LLM usage on its own progress event
    Given a studio evaluation over a dataset whose rows run an LLM node
    When each row finishes
    Then that row's progress event carries the node's token usage under the row's own trace id

  @unit
  Scenario: A ledger refusal never fails the workflow
    Given the spend pipeline refuses or fails on a workflow node's usage
    When the workflow run answers
    Then the run's events and answer reach the caller unchanged
    And the usage is handed to the worker to retry (modules/workflow/specs/workflow-provider-spend.feature)

  @unit
  Scenario: An own Instant Evals decision model records the provider tokens it used
    Given an organization judging with its own decision model
    When a classification answers
    Then the provider tokens land on the ledger as instant_eval_decision_model spend
    And the Instant Evals customer price stays zero
    And a ledger refusal is logged and keeps the verdict, and a write that throws is handed to the worker to retry (modules/instant-eval-judge/specs/instant-eval-judge-own-model-spend.feature)

  @unit @regression
  Scenario: A platform call carrying the project's own price is written at that price
    Given a platform call whose usage carries the project's price for its model
    When it lands on the ledger
    Then its row costs that price under the rate version it names, not the catalogue's
    And a call with no project price is still rated from the catalogue

  @unit @regression
  Scenario Outline: A Connect contract budget is debited at the list price whatever the project's own price
    Given a call on the customer's own provider account priced by the project's rule at <project price>
    And the organization has a Connect contract budget and an organization budget of its own
    When the call is debited
    Then the contract budget is debited at the list price, as it was before project prices
    And the organization's own budget and the online evaluation's day are debited at <project price>

    Examples:
      | project price            |
      | 0 USD                    |
      | ten times the list price |

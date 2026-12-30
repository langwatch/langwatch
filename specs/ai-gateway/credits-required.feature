Feature: A LangWatch models call needs prepaid credits before the first purchase

  As an organisation calling LangWatch models with a LangWatch API key
  I want a call I cannot pay for to be refused with a reason I can act on
  So that I know to buy credits, and nothing is charged that I did not agree to pay

  # ADR-252 (dev/docs/adr/252-prepaid-credits-pay-for-langwatch-models-calls.md). The models door
  # asks billing who pays before the judge runs; the gateway answers the refusal as its own
  # credits_required code (402), next to budget_exceeded, with the buy-credits tip.

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And the release flag "release_model_credits" is on for the organization
    And a LangWatch API key that may call LangWatch models

  @unit
  Scenario: A System One call before any credit purchase is refused with credits_required
    Given the organization is not usage-billed and never bought credits
    When the client POSTs /v1/systemone on a LangWatch model
    Then the response is 402 with code "credits_required"
    And the judge is never asked
    And nothing is charged

  @unit
  Scenario: A Decisions call before any credit purchase is refused with credits_required
    Given the organization is not usage-billed and never bought credits
    When the client POSTs /v1/decisions on a LangWatch model
    Then the response is 402 with code "credits_required"
    And the judge is never asked

  @unit
  Scenario: The gateway answers credits_required as its own refusal with the way to buy
    Given the models door refused the call with code "credits_required"
    When the gateway answers the caller
    Then the response is 402 with code "credits_required"
    And the answer tells the caller to buy credits on Plan & billing
    And the refusal is counted as the customer's to fix

  @unit
  Scenario: The free Instant Evals allowance never pays for an API call
    Given the organization never bought credits and has its $1 Instant Evals allowance unspent
    When the client POSTs /v1/systemone on a LangWatch model
    Then the response is 402 with code "credits_required"

  @unit
  Scenario: A paid model call never draws the free Instant Evals allowance
    Given the organization has credits left
    When the judge answers a System One call for it
    Then the judge does not check the free allowance
    And the call's spend is recorded as a LangWatch models call, not as Instant Evals

  @unit
  Scenario: A model call's spend is written to the ledger as a LangWatch models call
    Given the judge priced a LangWatch models call
    When gateway writes its ledger row
    Then the row's request type is "langwatch_models"
    And the judge's own free allowance total is not raised by it

  @unit
  Scenario: A usage-billed organisation with no credits is answered and billed monthly
    Given the organization is usage-billed and never bought credits
    When the client POSTs /v1/systemone on a LangWatch model
    Then the call is answered
    And the call's spend is recorded as a LangWatch models call

  @unit
  Scenario: A balance that cannot be read refuses with a retry and charges nothing
    Given billing cannot read the organization's balance and it is not usage-billed
    When the client POSTs /v1/systemone on a LangWatch model
    Then the response is 503 with code "hosted_service_unavailable"
    And the judge is never asked

  @unit
  Scenario: A payer read that outlasts the call's deadline refuses with a retry
    Given billing has not answered who pays when the door's 75 second deadline passes
    When the client POSTs /v1/systemone on a LangWatch model
    Then the response is 503 with code "hosted_service_unavailable"
    And the judge is never asked, so nothing is charged

  @unit
  Scenario: The judge gets only what is left of the call's deadline
    Given billing takes 20 seconds to answer who pays
    When the client POSTs /v1/systemone on a LangWatch model
    Then the judge's stop signal fires 55 seconds after the judge is asked
    So the door answers, and names any charge, before the gateway stops waiting

  @unit
  Scenario: With release_model_credits off a model call is admitted as before
    Given the release flag "release_model_credits" is off for the organization
    When the client POSTs /v1/systemone on a LangWatch model
    Then billing is not asked who pays
    And the judge checks the free allowance as before
    And the call's spend is recorded as Instant Evals

  @unit
  Scenario: PII calls keep their own Strict payer
    When the client POSTs /v1/pii/redact
    Then the models door does not ask the model call payer

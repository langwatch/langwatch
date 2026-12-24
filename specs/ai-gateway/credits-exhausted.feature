Feature: A LangWatch models call is refused once prepaid credits run out

  As an organisation that bought credits for LangWatch models
  I want calls to stop with a clear reason once the credits are spent
  So that I can top up, and LangWatch never bills a card I did not give

  # ADR-252 (dev/docs/adr/252-prepaid-credits-pay-for-langwatch-models-calls.md). Credits that ran
  # out, expired or were stopped all read as credits_exhausted (402). A paying answer is kept for a
  # minute, so calls inside that minute may run past $0; LangWatch absorbs that (ADR-250 decision 9).

  Background:
    Given the release flag "release_langwatch_models_api" is on for the organization
    And the release flag "release_model_credits" is on for the organization
    And a LangWatch API key that may call LangWatch models

  @unit
  Scenario: A call after the credits ran out is refused with credits_exhausted
    Given the organization is not usage-billed and bought credits that are all spent
    When the client POSTs /v1/systemone on a LangWatch model
    Then the response is 402 with code "credits_exhausted"
    And the judge is never asked
    And nothing is charged

  @unit
  Scenario: The gateway answers credits_exhausted as its own refusal with the way to top up
    Given the models door refused the call with code "credits_exhausted"
    When the gateway answers the caller
    Then the response is 402 with code "credits_exhausted"
    And the answer tells the caller to buy more credits on Plan & billing

  @unit
  Scenario: A paying answer is kept for a minute
    Given the organization has credits left
    When the client makes two calls within a minute
    Then billing is asked who pays once

  @unit
  Scenario: A refusal is asked again soon, so a purchase is honoured quickly
    Given the organization's credits are spent
    When it buys credits and calls again eleven seconds later
    Then billing is asked again and the call is answered

  @unit
  Scenario: A usage-billed organisation at $0 goes on to the monthly bill
    Given the organization is usage-billed and its credits are spent
    When the client POSTs /v1/systemone on a LangWatch model
    Then the call is answered

Feature: The online evaluations list says when a model shuts down
  As someone who runs online evaluations
  I want the list to tell me which ones judge with a model that shuts down soon
  So that I pick another model before they start to fail

  Background:
    Given it is 10 March 2027
    And OpenAI shuts GPT-5.4 nano down on 1 April 2027
    And OpenAI shut GPT-5 down on 11 December 2026

  @integration
  Scenario: An evaluation whose model shuts down within 30 days says so
    Given an online evaluation whose saved evaluator judges with GPT-5.4 nano
    When the online evaluations are listed
    Then its row says "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then."
    And an evaluation on a model with no shutdown date says nothing
    And it says so in the list of either online evaluation editor

  @integration
  Scenario: An evaluation whose model was shut down says so
    Given an online evaluation with no saved evaluator, judging with GPT-5
    When the online evaluations are listed
    Then its row says "GPT-5 shut down on 11 December 2026. Pick another model."
    And one whose saved evaluator holds no settings says so for the model of its own settings

  @integration
  Scenario: An evaluation on a custom model says nothing
    Given an admin added GPT-5.4 nano as a custom model, served by their own endpoint
    And an online evaluation judges with it
    When the online evaluations are listed
    Then its row says nothing about a shutdown
    But when that custom provider is switched off and OpenAI is on, its row says the day

  @integration
  Scenario: An evaluation on a vendor's regional address says the day
    Given the project calls OpenAI at its EU address, which added GPT-5.4 nano as a custom model
    And an online evaluation judges with it
    When the online evaluations are listed
    Then its row says the day, because the model is still OpenAI's own

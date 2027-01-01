Feature: The online evaluations list says when a model shuts down
  As someone who runs online evaluations
  I want the list to tell me which ones judge with a model that shuts down soon
  So that I pick another model before they start to fail

  What the notice says, and when it says nothing, is one rule for every list:
  modules/model-provider/specs/saved-model-notice.feature

  @integration
  Scenario: An evaluation says it for the model of its saved evaluator
    Given an online evaluation whose saved evaluator judges with GPT-5.4 nano
    When the online evaluations are listed
    Then its row carries the notice for GPT-5.4 nano
    And an evaluation that calls no model carries none
    And it does so in the list of either online evaluation editor

  @integration
  Scenario: An evaluation with no settings in a saved evaluator says it for its own model
    Given an online evaluation with no saved evaluator, judging with GPT-5
    When the online evaluations are listed
    Then its row carries the notice for GPT-5
    And one whose saved evaluator holds no settings carries it for the model of its own settings

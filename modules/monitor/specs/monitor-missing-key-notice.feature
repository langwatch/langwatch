Feature: A check that is off says which key it needs to check anything
  As someone who runs online evaluations
  I want a check that is off to tell me when it cannot check anything without a key
  So that I do not believe it protected me, and know how to make it work

  Background:
    Given a check on Azure Content Safety, Azure Prompt Shield or Azure Jailbreak needs an Azure Safety key of the project
    And a check on OpenAI Moderation needs an OpenAI key in the environment of a self-hosted server
    And OpenAI Moderation was never set up on LangWatch Cloud

  @integration
  Scenario: A check that is off without its Azure Safety key says so in its row
    Given an online evaluation on Azure Prompt Shield that is off
    And the project has no Azure Safety key
    When the online evaluations are listed
    Then its row says "This check needs an Azure Safety key to check anything, and this project has none."
    And it says so in the list of either online evaluation editor
    And it says so too when the check has no saved evaluator

  @integration
  Scenario: The page of a check without its Azure Safety key says what to do
    Given an online evaluation on Azure Prompt Shield that is off
    And the project has no Azure Safety key
    When the viewer opens its details page
    Then it says to add the key and turn the check on, or to edit it to judge with a model instead
    And a guardrail says to set up a new guardrail that uses a model, as it cannot be edited

  @integration
  Scenario: A check somebody turned off while its Azure Safety key is set says nothing
    Given an online evaluation on Azure Prompt Shield that is off
    And the project has an Azure Safety key
    When the online evaluations are listed
    Then its row says nothing about a key
    And it says nothing while the keys are still being read

  @integration
  Scenario: A check that is on, that paused itself or that needs no key says nothing
    Given the project has no Azure Safety key
    And an online evaluation on Azure Prompt Shield that is on
    And one on Azure Prompt Shield that paused itself and says why
    And one that judges with a model and is off
    When the online evaluations are listed
    Then no row says anything about a key

  @unit
  Scenario: A check on OpenAI Moderation that is off says what it needs where it runs
    Given an online evaluation on OpenAI Moderation that is off
    When its words are written
    Then on LangWatch Cloud they say it never checked anything, as OpenAI Moderation was never set up, and to judge with a model
    And on a self-hosted server they say it only works when the server has OPENAI_API_KEY, without saying that it is missing

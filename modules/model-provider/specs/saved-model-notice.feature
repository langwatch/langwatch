Feature: Every list says when a saved model shuts down
  As someone who runs evaluators, prompts, workflows and scenarios
  I want each list to tell me which ones are saved on a model that shuts down soon
  So that I pick another model before they start to fail

  The words are the ones the online evaluations list uses. Only the dates of a vendor's own
  service are known, so a model reached through Azure or at the customer's own address, or a
  custom one, says nothing.
  The model picker and the default models know the model but not the address, so they mark a
  model its vendor shut down at the customer's own address too.

  Background:
    Given it is 10 March 2027
    And OpenAI shuts GPT-5.4 nano down on 1 April 2027
    And OpenAI shut GPT-5 down on 11 December 2026

  @integration
  Scenario: A saved model that shuts down within 30 days says the day
    Given something saved on GPT-5.4 nano
    When its list is shown
    Then it says "GPT-5.4 Nano shuts down on 1 April 2027. Pick another model before then."
    And something saved on a model with no shutdown date says nothing

  @integration
  Scenario: A saved model that was shut down says so
    Given something saved on GPT-5
    When its list is shown
    Then it says "GPT-5 shut down on 11 December 2026. Pick another model."

  @integration
  Scenario: A saved model we no longer offer says so
    Given something saved on GPT-3.5 Turbo, which left our model list before OpenAI shut it down
    When its list is shown
    Then it says "GPT-3.5 Turbo shut down on 23 October 2026. Pick another model."

  @integration
  Scenario: Something that runs several models has one line for each that shuts down
    Given something that runs GPT-5, GPT-5.4 nano and a model with no shutdown date
    When its list is shown
    Then it has one line for GPT-5 and one for GPT-5.4 nano

  @integration
  Scenario: A row with no room for the sentence is marked
    Given a prompt saved on GPT-5.4 nano
    When the prompt studio lists it
    Then its row carries a mark that says the sentence on hover, and when it is reached with the keyboard

  @integration
  Scenario: A saved custom model says nothing
    Given an admin added GPT-5.4 nano as a custom model, served by their own endpoint
    And something is saved on it
    When its list is shown
    Then it says nothing about a shutdown
    But when that custom provider is switched off and OpenAI is on, it says the day
    And it does so when the provider row the project runs on has the model built in

  @integration
  Scenario: A provider at the customer's own address says nothing
    Given the project's OpenAI provider calls the customer's own address
    And something is saved on GPT-5 and on GPT-3.5 Turbo
    When its list is shown
    Then it says nothing about a shutdown
    But when the address is one of OpenAI's own, such as its EU address, it says the day
    And it does so when saving that address added the model as a custom one
    And when only a provider row the project does not use is at the customer's own address

  @integration
  Scenario: A model reached through Azure says nothing
    Given something saved on Azure's GPT-5.4 nano
    When its list is shown
    Then it says nothing about a shutdown

  @integration
  Scenario: The evaluators list says it on the evaluator's card
    Given an evaluator that judges with GPT-5.4 nano
    When the evaluators are listed
    Then its card carries the notice for GPT-5.4 nano

  @integration
  Scenario: The prompts list says it for the prompt
    Given a prompt saved on GPT-5.4 nano
    When the prompt studio lists it
    Then its row carries the notice for GPT-5.4 nano

  @unit
  Scenario: The workflows list learns of a model from 30 days before its day
    Given a workflow whose running version calls a model that shuts down
    When the project's workflows on a model that shuts down are read 31 days before that day
    Then the workflow is not among them
    But from 30 days before, and after the day, it is

  @integration
  Scenario: The workflows list says it for the version that runs
    Given a workflow whose published version runs GPT-5.4 nano
    And its later draft runs a model with no shutdown date
    When the workflows are listed
    Then its card carries the notice for GPT-5.4 nano

  @unit
  Scenario: A workflow's models are read from the version that runs
    Given a workflow whose published version runs a model that shuts down
    When the models that shut down are read for the project
    Then the workflow is answered with that model, whatever its later draft runs
    And a workflow that was never published is read from its latest version
    And neither an archived workflow nor one of another project is answered

  @unit
  Scenario: The workflows list says the new model once a version is saved or published
    Given the workflows list has read which workflows run a model that shuts down
    When a workflow in that project is saved, published, unpublished, created or archived
    Then that read is refreshed for that project only

  @unit
  Scenario: Reading the workflows on a model that shuts down asks for the permission to view them
    When someone reads them for a project
    Then they are answered for that project, or refused when they may not view its workflows

  @integration
  Scenario: The scenarios list says it for the models a scenario overrides
    Given a scenario whose own judge model is GPT-5.4 nano
    When the scenarios are listed
    Then its row carries the notice for GPT-5.4 nano
    And a scenario that uses the project's default models carries none

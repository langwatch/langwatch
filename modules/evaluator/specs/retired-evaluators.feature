Feature: A retired evaluator is a judge with a prompt you can read
  As a team that still names a built-in evaluator LangWatch retired
  I want it to run as a judge whose model and question I can see
  So that nothing answers for me behind a name that is not what runs

  ADR-286. A retired evaluator is not in the catalogue. One table, old id and settings to judge, says
  what it means: the upgrade writes that judge for a saved one, and a call by the old id through the
  API, an SDK, an experiment, a workflow or a guardrail runs it. "lingua/language_detection" is the
  first row: the question of the "Replies in the right language" template.

  @unit
  Scenario: A retired evaluator is not in the catalogue
    When the built-in evaluators are listed
    Then "lingua/language_detection" is not one of them
    And a row or a result that still names it reads as "Language Detection"

  @unit
  Scenario: A call by the old id runs the judge the upgrade writes
    Given a call that names "lingua/language_detection" and no expected language
    When it is evaluated
    Then LangWatch Instant is asked the template's question over the input and the output
    And a reply in the wrong language answers not passed, and one in the right language passed
    And the details name the judge and the model that ran
    And the result carries what the call cost

  @unit
  Scenario: A named language is what the question asks for
    Given settings set to "output matches a language" with Dutch named
    When the judge is read from the table
    Then its question asks whether the reply is in Dutch and reads the output only
    And set to "input matches output" its question asks whether both are in Dutch

  @unit
  Scenario: The settings no question reads are accepted
    Given settings that carry "min_words", "threshold" or a language nothing is called
    When the judge is read from the table
    Then its question is the same as without them

  @unit
  Scenario: A self-hosted install asks its own decision model
    Given a self-hosted install whose project has a decision model of its own
    When a call by the old id is evaluated
    Then the first of the project's own decision models is asked the same question

  @unit
  Scenario: With no decision model the result says what to set up
    Given an install with no LangWatch Instant and no decision model of its own
    When a call by the old id is evaluated
    Then the result is an error that names Settings > Model Providers
    And no text is reported as passed

  @unit
  Scenario: A used-up allowance is an error, not a free answer
    Given an organization whose LangWatch Instant allowance is used
    When a call by the old id is evaluated
    Then the result is an error that says so and no other model is asked

  @unit
  Scenario: A guardrail by the old id that was not judged does not pass
    Given a "lingua/language_detection" guardrail called over the API
    When its judge answers an error
    Then the guardrail answers not passed

Feature: Language detection asks a decision model
  As a team whose agent answers in more than one language
  I want the language check to read the reply the way a person would
  So that it says when an answer came back in the wrong language

  ADR-286. `lingua/language_detection` keeps its type and its settings for saved evaluators, online
  evaluations, experiments, workflows and API calls. It asks the question of the "Replies in the
  right language" template. "Expected language" names the language the question asks for.
  `min_words` and `threshold` are accepted and do nothing.

  @unit
  Scenario: Language detection asks the question of the right language template
    Given a language detection run whose settings name no expected language
    When it is evaluated
    Then LangWatch Instant is asked the template's question over the input and the output
    And a reply in the wrong language answers not passed with a score of 0
    And a reply in the right language answers passed with a score of 1
    And the result carries what the call cost

  @unit
  Scenario: A named language is what the question asks for
    Given a language detection run set to "output matches a language" with Dutch named
    When it is evaluated
    Then the question asks whether the reply is in Dutch and reads the output only
    And set to "input matches output" the question asks whether both are in Dutch

  @unit
  Scenario: The settings no question reads are accepted
    Given a language detection run whose settings carry "min_words" and "threshold"
    When it is evaluated
    Then the question is the same as without them

  @unit
  Scenario: Where LangWatch Instant is not available the project's own decision model answers
    Given a project LangWatch Instant does not answer, because it is not set up or its allowance is used
    And the project has a decision model of its own
    When a language detection run is evaluated
    Then the first of the project's own decision models is asked the same question

  @unit
  Scenario: With no decision model at all the result says what to set up
    Given a project LangWatch Instant does not answer and that has no decision model of its own
    When a language detection run is evaluated
    Then the result is an error that names Settings > Model Providers
    And no text is reported as passed

  @unit
  Scenario: A language guardrail that was not judged does not pass
    Given a language detection guardrail called over the API
    When its evaluator answers an error
    Then the guardrail answers not passed

  @unit
  Scenario: A text with nothing in it is skipped
    Given a language detection run whose output is blank
    When it is evaluated
    Then it is skipped and no model is asked

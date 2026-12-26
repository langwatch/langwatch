Feature: A RAGAS evaluator is a judge with a prompt you can read
  As a team that scores with "Rubrics Based Scoring" or "SQL Query Equivalence"
  I want it to run as a LangWatch judge with my model, my rubric and the same kind of result
  So that my scores keep their meaning and I can read and edit what the model is asked

  Both ask a model one question today, inside the RAGAS library. The judge asks the same question
  from its own prompt. What a saved evaluator skips today, it still skips: that is written in the
  judge's settings, and a new judge without them has long content cut to fit as before.

  @unit
  Scenario: A rubric becomes a score judge with the rubric in its prompt
    Given a "ragas/rubrics_based_scoring" evaluator with three levels of its own
    When its judge is read
    Then it is a score judge from 1 to 3 whose prompt lists the three levels by number
    And it reads the user's message and the reply

  @unit
  Scenario: A rubric that names no levels uses the five it always had
    Given a "ragas/rubrics_based_scoring" evaluator with no rubric saved
    When its judge is read
    Then it is a score judge from 1 to 5 with the five default levels

  @unit
  Scenario: A rubric reads the expected output only when there is one
    Given a "ragas/rubrics_based_scoring" evaluator
    When its judge is read for a run with an expected output, then for one without
    Then only the first prompt has a reference answer

  @unit
  Scenario: SQL equivalence becomes a pass or fail judge
    Given a "ragas/sql_query_equivalence" evaluator
    When its judge is read
    Then it is a pass or fail judge that fails on false
    And its prompt reads the database schema, the reference query and the generated query

  @unit
  Scenario: The model the customer picked stays
    Given a RAGAS evaluator saved with a model, and one saved without
    When their judges are read
    Then the first names that model and the second names none, so the project's own default runs

  @unit
  Scenario: The token limit stays a skip
    Given a RAGAS evaluator saved with a limit of 500 tokens, and one saved without
    When their judges are read
    Then the first skips content over 500 tokens and the second over 2048

  @unit
  Scenario: Another evaluator has no RAGAS judge
    When the judge of "ragas/bleu_score", "ragas/response_relevancy" or "langevals/llm_score" is read
    Then there is none

  @unit
  Scenario: Content over the limit is skipped, and no model is asked
    Given a judge that skips content over 20 tokens
    When a run's fields hold more than that
    Then the run is skipped as too large, and the details name the limit and the count

  @unit
  Scenario: Content under the limit is sent whole
    Given a judge that skips content over 2048 tokens
    When a run's fields hold 2000 tokens and the prompt takes the total over the limit
    Then the model is asked and nothing is cut

  @unit
  Scenario: Queries are not compared without a schema
    Given the judge of a "ragas/sql_query_equivalence" evaluator
    When a run has both queries and no expected contexts, or only empty ones
    Then the run is skipped for the missing field, and no model is asked

  @unit
  Scenario: The filled prompt holds the run's own queries
    Given the judge of a "ragas/sql_query_equivalence" evaluator
    When a run has a schema and both queries
    Then the model is asked with all three in the prompt

  @unit
  Scenario: A judge that names no skip has its content cut to fit
    Given an LLM judge with a limit of 2048 tokens that asks for no skip
    When a run's output is longer than that
    Then the model is asked with the output cut, and the result notes it

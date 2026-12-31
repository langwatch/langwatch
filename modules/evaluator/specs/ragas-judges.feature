Feature: A RAGAS evaluator is a judge with a prompt you can read
  As a team that scores with a RAGAS evaluator
  I want it to run as a LangWatch judge with my model, my settings and the same kind of result
  So that my scores keep their meaning and I can read and edit what the model is asked

  Rubrics and SQL equivalence ask a model one question. Faithfulness, factual correctness, response
  context recall, response context precision and summarization ask for a list of claims, contexts or
  questions, each with a verdict and a reason, and the score is computed from the list by the formula
  RAGAS uses. The list is in the result's details. What a saved evaluator skips today, it still skips:
  that is written in the judge's settings, and a new judge without them has long content cut to fit.
  A field a run may lack sits in a condition of the prompt, so a saved evaluator has one prompt.

  Response relevancy compared the question with questions made up from the answer. It asks the judge
  what that stood for: how well the answer addresses the question. The checks keep their ids, their
  names and their settings; nothing saved is rewritten.

  @unit
  Scenario: A rubric becomes a score judge with the rubric in its prompt
    Given a "ragas/rubrics_based_scoring" evaluator with three levels of its own
    When its judge is read
    Then it is a score judge from 1 to 3 whose prompt lists the three levels by number
    And it reads the user's message and the reply, and may read an expected output

  @unit
  Scenario: A rubric that names no levels uses the five it always had
    Given a "ragas/rubrics_based_scoring" evaluator with no rubric saved
    When its judge is read
    Then it is a score judge from 1 to 5 with the five default levels

  @unit
  Scenario: A rubric reads the expected output only when there is one
    Given a "ragas/rubrics_based_scoring" evaluator
    When its one prompt is read for a run with an expected output, then for one without
    Then only the first has a reference answer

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
  Scenario: No ported judge needs to know what a run carries
    Given each RAGAS evaluator that is read as a judge
    When its judge is read from its saved settings alone
    Then its prompt can go without the question for faithfulness, without the expected output for a rubric, and without either answer for context precision
    And every condition in it is closed

  @unit
  Scenario: Response relevancy asks how well the answer addresses the question
    Given a "ragas/response_relevancy" evaluator with an embeddings model saved
    When its judge is read
    Then it is a score judge from 0 to 1 that reads the question and the answer
    And it names no embeddings model, since it compares no made-up questions

  @unit
  Scenario: A RAGAS check is answered by its judge whatever the editor flag says
    Given a project whose online evaluations editor is off
    When a call names any of the eight RAGAS checks that ask a model
    Then the model picked for it is asked, and the evaluator service is not called

  @unit
  Scenario: An online evaluation of a RAGAS check runs the same judge
    Given an online evaluation that names "ragas/faithfulness"
    When it is evaluated
    Then the judge is asked, and the evaluation keeps its name and its settings

  @unit
  Scenario: A RAGAS check on a model that is not enabled is refused before it is asked
    Given a "ragas/faithfulness" evaluator on a model the project did not enable
    When it is evaluated
    Then the refusal of the model is the answer, and no model is asked

  @unit
  Scenario: A run without a required field is an error that costs nothing
    Given an online evaluation of each RAGAS check that asks a model
    And a query that does not select one of the fields the check requires
    When a trace is evaluated
    Then the run is an error that names the field, and no model is asked

  @unit
  Scenario: Another evaluator has no RAGAS judge
    When the judge of "ragas/bleu_score", "ragas/context_recall" or "langevals/llm_score" is read
    Then there is none

  @unit
  Scenario: Content over the limit is skipped, and no model is asked
    Given a judge that skips content over 20 tokens
    When a run's fields hold more than that
    Then the run is skipped as too large, and the details name the limit and the count

  @unit
  Scenario: Content the model cannot be sent whole is skipped, not cut
    Given a judge that skips content over its limit, on a model that takes less than that limit
    When its content, a variable or a stable variable would have to be cut for the model
    Then the result is skipped as too large, and no model is asked

  @unit
  Scenario: Content under the limit is sent whole
    Given a judge that skips content over 2048 tokens
    When a run's fields hold 2000 tokens and the prompt takes the total over the limit
    Then the model is asked and nothing is cut

  @unit
  Scenario: A large stable variable is sent whole when the whole request fits
    Given a judge that skips content over 100000 tokens, and one that names no skip
    When a run holds a short output and a stable variable of about 80000 tokens
    Then the first is asked with that variable whole
    And the second is asked with it cut to its share, as before

  @unit
  Scenario: What is sent without being named counts toward the limit
    Given a judge that skips content over 100 tokens and whose prompt names only the output
    When a run also holds a larger input or stable variable
    Then the run is skipped as too large
    But a judge that is sent only the fields it names is asked

  # RAGAS counted with a tokenizer. The estimate is close for English and higher for a script whose
  # characters take several bytes, so content near the limit may be skipped where it was not, or the
  # other way round.
  @unit
  Scenario: The size of the content is an estimate from its bytes
    Given a judge that skips content over 300 tokens
    When a run's output is 1200 bytes, then 1201, in English and in Japanese
    Then the first is asked and the second is skipped, since four bytes count as one token

  @unit
  Scenario: Queries are not compared without a schema
    Given the judge of a "ragas/sql_query_equivalence" evaluator
    When a run has both queries and no expected contexts, or only empty ones
    Then the run is skipped for the missing field, and no model is asked

  @unit
  Scenario: Contexts are not judged without any answer
    Given the judge of a "ragas/response_context_precision" evaluator
    When a run has contexts, and neither an expected output nor an output
    Then the run is skipped for the missing fields, and no model is asked

  @unit
  Scenario: One answer is enough, and only that one is sent
    Given the judge of a "ragas/response_context_precision" evaluator
    When a run has an output, an expected output, or both
    Then the model is asked with the expected output when there is one, else with the output

  @unit
  Scenario: A field only the unused side names is not missing
    Given a judge skipped without an input, whose prompt names the input only when there is no expected output
    When a run has both
    Then the model is asked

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

  @unit
  Scenario: Faithfulness is the share of claims the contexts support
    Given a "ragas/faithfulness" evaluator
    When its judge is read
    Then it is a score judge that lists the answer's claims and scores the share that pass
    And its prompt reads the contexts and the answer, and the question only when the run has one

  @unit
  Scenario: Faithfulness skips an answer that does not know, unless told not to
    Given a "ragas/faithfulness" evaluator, and one with "autodetect_dont_know" off
    When their judges are read
    Then only the first skips an answer that says it does not know

  @unit
  Scenario: Factual correctness keeps its mode, atomicity and coverage
    Given a "ragas/factual_correctness" evaluator with a mode, an atomicity and a coverage saved
    When its judge is read
    Then the score is computed by that mode, and the prompt asks for claims of that size and detail
    And only the precision mode leaves out the claims of the expected answer

  @unit
  Scenario: Response context recall lists the sentences of the expected answer
    Given a "ragas/response_context_recall" evaluator
    When its judge is read
    Then it scores the share of the expected answer's sentences the contexts hold
    And its prompt does not read the output

  @unit
  Scenario: Response context precision reads one answer
    Given a "ragas/response_context_precision" evaluator
    When its one prompt is read for a run with an expected output, then for one without
    Then the first judges the contexts by the expected output and the second by the output

  @unit
  Scenario: Summarization asks questions of the summary
    Given a "ragas/summarization_score" evaluator
    When its judge is read
    Then it lists questions the source answers with yes, and reads the source and the summary
    And a source with no names, dates or amounts is asked about its main subjects

  @unit
  Scenario: A list is scored by the formula RAGAS uses
    Given lists of verdicts whose RAGAS scores are known
    When each is scored
    Then the share, the average precision, the precision, the recall and the F1 are those of RAGAS

  @unit
  Scenario: A summary is scored on what it keeps and how short it is
    Given a summary that answers half of the questions and is a quarter of its source's length
    When the list is scored
    Then the score is half the share of answers plus half the length saved

  @unit
  Scenario: The details list every item with its verdict and reason
    Given a list with one claim that passes and one that fails
    When the result is read
    Then the score is 0.5, and the details give each claim, its verdict and the reason
    And the result has the cost of the call

  @unit
  Scenario: The details keep the two sides of a comparison apart
    Given a verdict on the claims of an answer and on those of the expected answer
    When the result is read
    Then the details list each side under its own heading

  @unit
  Scenario: An answer with no claims is skipped
    Given a faithfulness, response context recall or summarization judge that listed no items
    When the result is read
    Then the run is skipped, since there is nothing to score

  @unit
  Scenario: A factual comparison with no claims is a zero
    Given a factual correctness judge that listed no claims on either side
    When the result is read
    Then the score is 0, as RAGAS gave

  @unit
  Scenario: A list judge that ends in a skip or an error keeps what it cost
    Given a judge that listed no items, and one that left a context out
    When each result is read
    Then the skip and the error both have the cost of the call and the note on what was cut

  @unit
  Scenario: A summary that is not text is measured as the text the judge read
    Given a summary that is a list, and one that is the same list as JSON text
    When each is scored on how short it is
    Then both have the same score

  @unit
  Scenario: An answer that does not know is skipped only when almost nothing in it passes
    Given a verdict that the answer says it does not know
    When none of its claims pass, then when one of two does
    Then the first is skipped and the second is scored

  @unit
  Scenario: A context without a verdict is an error, not a guess
    Given a run with three contexts
    When the judge gives a verdict on two of them
    Then the result is an error that says two of three contexts were judged

  @unit
  Scenario: A list judge is asked for its list
    Given a score judge whose settings name a list formula
    When its request is made
    Then the answer it must give is the list that formula reads, and not a score

  @unit
  Scenario: Contexts that do not fit are not scored by rank
    Given a context precision judge that asks for no skip
    When a run's contexts are longer than its limit
    Then the run is skipped as too large, since the score needs every context at its rank

  @unit
  Scenario: The model reads only the fields the prompt names
    Given a response context recall judge
    When a run also carries an output
    Then the output is not sent to the model and is not counted against the limit

  @unit
  Scenario: A judge run through the API keeps its options
    Given a judge whose settings name a list formula, skips and the fields it reads
    When its settings are read for a run through the evaluate endpoint
    Then every one of them is still there

  @unit
  Scenario: Examples take nothing of a limit that skips
    Given a judge that skips content over its limit and holds an example a person corrected
    When a run's content is just under the limit
    Then the model is asked, with the example ahead of the content

  @unit
  Scenario: A list judge is not shown answers it cannot give
    Given a judge that answers with a list and holds an example corrected to a score
    When a run is judged
    Then the example is not sent, since its answer is a score and not a list

  @unit
  Scenario: A RAGAS evaluator and a retired check count as answered by a judge model
    When an evaluator's type is asked whether a judge model answers it
    Then an LLM judge, a RAGAS evaluator with a judge and a retired check are
    And a check with one right answer and a type no judge answers are not

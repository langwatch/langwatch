Feature: A completion is answered in the caller's JSON schema
  As the gateway's LangWatch models door
  I want one judge call that answers a conversation in the caller's own schema
  So that an OpenAI client gets a valid answer and nothing in it is made up

  # Decision: ../adrs/004-a-completion-answers-in-the-callers-schema.md. A decision fills a
  # schema only when ADR-003's rule says it fits; otherwise an LLM writes it, or Instant refuses.

  @unit
  Scenario: A schema that fits is answered by one judge call and filled from its verdict
    Given a schema the rule fits and the Evals model
    When the completion is asked and the decision backend says 0.94
    Then the judge is called once with the fitted question
    And the answer is the filled JSON, with route "decision"

  @unit
  Scenario: A fitted call the router escalated to an LLM says so
    Given a schema the rule fits and a judgement an LLM backend answered
    When the completion is filled
    Then the route is "llm"

  @unit
  Scenario: A schema that does not fit is written by one LLM call with the schema as its forced tool
    Given a schema that requires reasoning text and the Evals or Judge model
    When the completion is asked
    Then one LLM call is sent with the caller's schema as the only tool, forced
    And the tool's input, checked against the caller's schema, is the answer, with route "llm"

  @unit
  Scenario: The LLM that writes the schema is one the model's own llm_judge route reaches
    Given a route table whose llm_judge route escalates to an LLM backend, and a scenario decision backend
    When a schema that does not fit is asked
    Then the LLM call goes to the llm_judge route's LLM backend, then its enabled fallbacks
    And never to the scenario decision backend alone

  @unit
  Scenario: With no LLM on the route a schema that does not fit is refused, and nothing is charged
    Given a route table whose llm_judge route reaches only decision backends
    When a schema that does not fit is asked on Evals
    Then the answer is refused as "llm_unavailable" and nothing is recorded

  @unit
  Scenario: An LLM that fails before billing anything is refused as unavailable, and nothing is charged
    Given every LLM on the llm_judge route fails without an answer or a bill
    When a schema that does not fit is asked on Evals
    Then the answer is refused as "llm_unavailable" and nothing is recorded

  @unit
  Scenario: A completion whose model timed out says it may still be charged
    Given an LLM that did not answer in time and may report its usage later
    When a schema that does not fit is asked on Evals
    Then the answer is refused as "llm_unavailable", marked as one that may still be charged
    And a model that refused the call leaves no such mark

  @unit
  Scenario: A fitted call the judge skipped without charging is not answered, and charges nothing
    Given a schema that fits and a decision backend that fails
    When the completion is asked on Evals
    Then the answer is skipped with the judge's reason, as a System One call would be
    And nothing is recorded

  @unit
  Scenario: A completion stopped after a paid LLM attempt still records what it was charged
    Given the first LLM on the route billed an attempt and gave no answer
    When the caller stops the call while the fallback LLM is asked
    Then the paid attempt is recorded once
    And the stop is passed on naming its tokens and recorded price, so the caller gets 422 with usage

  @unit
  Scenario: A fitted Instant call honours the project's routed Instant flag
    Given a schema that fits and the Instant model
    When the completion is asked with the project's routed Instant flag on
    Then the fitted question is checked as System One checks a call
    And the judge is sent the "search" route only when that check says routed
    And with the every-call flag on the check covers a score or category too
    And with both flags off nothing is checked and no route is sent

  @unit
  Scenario: A paid completion writes one spend row at the answer's price
    Given a completion billed as a model call on "langwatch/evals-preview"
    When it is answered by a decision or written by an LLM
    Then one spend row is recorded under that model, billed as a model call
    And the answer's price is that row's price

  @unit
  Scenario: A writer that answers no tool falls back to the next, and both are charged in one row
    Given a route whose first LLM falls back to a second
    When the first LLM answers no tool and the second answers
    Then one spend row carries both calls' tokens and price

  @unit
  Scenario: Instant has no LLM leg
    Given a schema that does not fit and the Instant model
    When the completion is asked
    Then the answer is refused as "schema_needs_llm" and no backend is called

  @unit
  Scenario: An LLM answer outside the caller's schema is incomplete and still charged
    Given an LLM that answers the tool with a field of the wrong type
    When the completion is asked
    Then the answer is incomplete as "answer_not_in_schema" with the price it was charged

  @unit
  Scenario: A decision that gave nothing writable is incomplete and never retried on an LLM
    Given a schema with a probability field and a judgement an LLM backend answered
    When the completion is filled
    Then the answer is incomplete as "decision_unwritable" with the judge's price
    And no LLM call is sent

  @unit
  Scenario: A completion the model refused to judge says so
    Given a call whose last model refused the text, on a fitted schema or a written one
    When the completion is asked
    Then the answer is incomplete as "model_refused" with the price it was charged
    But a refusal before another model answers leaves no trace in the answer

  @unit
  Scenario: A refusal that used no tokens is skipped as refused, never as unavailable
    Given a written schema whose LLM refuses the text and bills no tokens
    When the completion is asked
    Then the answer is skipped as "classifier_refused" and no spend is recorded

  @unit
  Scenario: One LLM-written completion is one spend row under the public model, billed as a model call
    Given a paid call with a request key
    When a schema that does not fit is answered on Judge
    Then one priced fact is recorded under "langwatch/judge-preview", billed as a model call
    And the same request key sent twice, charged twice by the provider, is two spend rows

  @unit
  Scenario: A capped organization's LLM completion holds its worst case before it sends
    Given an organization on the free budget with less left than the call's worst case
    When a schema that does not fit is asked, unbilled
    Then no LLM call is sent and the answer is refused as exhausted

  @integration
  Scenario: Every corpus schema is answered through the completion on every backend kind
    Given each sendable fixture of the JSON schema corpus and the fake upstream of every backend kind
    When the completion is asked
    Then a fitting fixture is filled from the decision exactly as the fixture's JSON
    And a refused fixture is written by the LLM kind, validated against the caller's schema

  @unit
  Scenario: A schema no LLM can take is refused before anything is sent
    Given a schema whose root is not an object, that is not a valid schema, that has patternProperties, or that refers to itself
    When a completion is asked on Evals
    Then the answer is refused as "schema_unusable" and nothing is sent or charged

  @unit
  Scenario: A caller's regex pattern is sent to the model but never run on our servers
    Given a schema whose string field has a pattern that takes exponential time to test
    And the LLM answers a value that would make that pattern backtrack
    When the completion is asked on Evals
    Then it completes at once, and the pattern was not used to check the answer

  @unit
  Scenario: The slowest schema the gateway's size limits allow is checked quickly
    Given the slowest schema shapes that fit the size limits
    When the judge checks each as a schema, and an answer against it
    Then the code generated for each stays under a fixed size, and the schema is compiled once per completion

  @unit
  Scenario: A schema nested deeper than the size limits allow is refused, not a crash
    Given a schema nested 10,000 levels deep reaches the judge
    When a completion is asked on Evals
    Then the answer is refused as "schema_unusable" and nothing is sent or charged

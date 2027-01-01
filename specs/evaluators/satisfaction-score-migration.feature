Feature: Migrate satisfaction score to sentiment evaluator
  As a platform operator
  I want sentiment to be a standard evaluator, asked of the project's decision model (ADR-288)
  So that it follows the same infrastructure as all other evaluators

  # modules/evaluator/specs/retired-evaluators.feature holds how a saved
  # sentiment evaluator runs. The remaining
  # @unit/@integration assertions (analytics
  # dashboard no longer shows satisfaction graph; trace processing
  # pipeline no longer emits satisfaction events) need a fresh test
  # against the post-migration analytics page render and the trace
  # pipeline's subscriber list.

  Background:
    The satisfaction score was previously computed by a subscriber in the trace processing pipeline,
    calling out to langwatch_nlp's sentiment analysis endpoint. An online evaluation
    that asks how the person feels replaces it.

    This is a breaking change - existing customers lose the automatic satisfaction score.
    An LLM judge, such as the "User frustration" template, can pass or fail a conversation in its
    place. It gives no satisfaction score.

  @unit @unimplemented
  Scenario: Sentiment evaluator computes sentiment from input text
    Given a saved sentiment evaluator and an input text
    When the evaluator runs
    Then it returns a label of "positive", "negative" or "neutral"
    And it returns no score and no pass or fail

  @integration @unimplemented
  Scenario: Analytics dashboard no longer shows satisfaction graph
    Given the analytics home dashboard
    When the page renders
    Then there is no satisfaction score graph section

  @unit @unimplemented
  Scenario: Trace processing pipeline no longer computes satisfaction score
    Given the trace processing pipeline
    When a new trace is ingested
    Then no satisfaction score subscriber is triggered
    And no satisfaction score event is emitted

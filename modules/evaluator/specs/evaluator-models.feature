Feature: The models a saved evaluator calls
  A list that shows what an evaluator costs names the models it pays for: the
  judge model, and the embeddings model for evaluators that embed text.

  @unit @regression
  Scenario: An evaluator that embeds text names its embeddings model too
    Given a built-in evaluator saved with a model and an embeddings model
    When its models are read
    Then both models are named, each once

  @unit
  Scenario: A code or workflow evaluator names no model
    Given a workflow evaluator
    When its models are read
    Then no model is named

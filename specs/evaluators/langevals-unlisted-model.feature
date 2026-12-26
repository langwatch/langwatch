Feature: Evaluators judge with a model litellm has no entry for
  As someone whose models sit behind my own gateway
  I want every evaluator to run with the name my gateway gives a model
  So that a check does not fail because the name is missing from a public price list

  # litellm knows the token limit of the public model names only. A custom
  # provider's model name, such as one behind a LiteLLM or vLLM address, is not
  # there. The evaluator then uses its own default limit.

  @unit @regression
  Scenario Outline: An evaluator runs on a model name litellm does not know
    Given <evaluator> whose model has a name litellm does not know, with or without a slash in it
    When it evaluates a message
    Then the result is processed
    And it carries no cost

    Examples:
      | evaluator                   |
      | off topic                   |
      | query resolution            |
      | competitor (LLM)            |
      | competitor (function call)  |
      | sentiment                   |

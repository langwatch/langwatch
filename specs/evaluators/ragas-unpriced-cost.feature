Feature: A built-in ragas evaluator reports an unpriced judge model's cost as unknown
  As someone reading what each evaluator costs
  I want a judge model with no known price to show its cost as unknown
  So that evaluation spend is never understated as zero

  # The LLM-based ragas evaluators (faithfulness, factual correctness, response
  # relevancy, context precision and recall, rubrics based scoring, SQL query
  # equivalence, summarization score) price their judge calls from the model's
  # tokens. A model with no price, such as a custom Azure deployment name, has
  # no cost to report: the result carries none, and the evaluation stores none.

  @unit @regression
  Scenario: A built-in evaluator judged on an unpriced model records no cost, not zero
    Given a ragas evaluator whose judge model has no known price
    When the evaluation finishes
    Then its result carries no cost

  @unit
  Scenario: A built-in evaluator judged on a priced model is priced from its tokens
    Given a ragas evaluator whose judge model has a known price
    When the evaluation finishes
    Then its result carries the cost of its prompt and completion tokens in USD

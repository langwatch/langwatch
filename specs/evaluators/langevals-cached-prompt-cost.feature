Feature: A judge that runs in langevals is priced with its prompt cache
  As someone reading what each evaluation costs
  I want the part of a prompt served from the provider's cache priced at the cached rate
  So that the cost shown is the cost my provider bills

  # Gemini counts cached tokens inside the prompt and caches repeated prompts by
  # itself. Claude counts cache reads and writes beside the prompt. Both reach
  # langevals as one prompt total with the cached part stated next to it.

  @unit @regression
  Scenario Outline: A built-in evaluator prices the cached part of its prompts at the cached rate
    Given a ragas evaluator or an LLM Answer Match judging on "<model>"
    When the provider reports that part of the prompt was read from its cache
    Then the evaluation cost charges that part at the cached rate, once
    And the rest of the prompt at the full rate

    Examples:
      | model                         |
      | vertex_ai/gemini-2.5-flash    |
      | vertex_ai/claude-sonnet-4-5   |

  @unit @regression
  Scenario Outline: A cached prompt on an OpenAI service tier keeps its cached rate
    Given a ragas evaluator or an LLM Answer Match judging on an OpenAI model
    When OpenAI answers on its "<tier>" tier and states a cached count
    Then the cached part of the prompt is charged at the cached rate, once

    Examples:
      | tier     |
      | priority |
      | flex     |

  @unit
  Scenario: A judge answer that states no cached count is priced in full
    Given a ragas evaluator judging on a priced model
    When the provider reports no cached count
    Then the whole prompt is charged at the full rate

  @unit @regression
  Scenario: A judge asked twice is priced with the cache of both answers
    Given an LLM judge whose first answer leaves the verdict out
    And the provider served part of the prompt from its cache both times
    When the judge is asked once more
    Then the usage of the call counts the cached tokens of both answers
    And its cost charges them at the cached rate

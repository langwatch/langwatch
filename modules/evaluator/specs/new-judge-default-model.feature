Feature: A new project's LLM judge defaults to LangWatch Evals (preview)
  As someone setting up a new project
  I want my first LLM judge to default to LangWatch Evals (preview)
  So that it runs before I configure any model provider

  # A new project here is one with no default model and no enabled model provider: the state a
  # project stays in until its first provider is saved, which also seeds its defaults. Its judge
  # used to default to a provider model it had no key for. The hosted judge draws the
  # organisation's free Instant Evals allowance, then is refused as any Instant Evals call is
  # (ADR-174). Decision: modules/evaluator/adrs/002-a-new-projects-judge-defaults-to-langwatch-evals.md

  @unit @integration
  Scenario: A new project's LLM judge defaults to LangWatch Evals (preview) where it is released
    Given LangWatch Evals (preview) is released for the project
    And the project has no default model and no enabled model provider
    When a new "langevals/llm_boolean" judge is filled with its defaults
    Then its model is LangWatch Evals (preview)

  @unit
  Scenario: A project with its own provider keeps today's default
    Given LangWatch Evals (preview) is released for the project
    And the project has no default model but an enabled model provider
    When a new "langevals/llm_boolean" judge is filled with its defaults
    Then its model is today's default provider model

  @unit
  Scenario: A project's own default model still wins
    Given LangWatch Evals (preview) is released for the project
    And the project's default model is "anthropic/claude-sonnet-4"
    When a new "langevals/llm_boolean" judge is filled with its defaults
    Then its model is "anthropic/claude-sonnet-4"

  @unit
  Scenario: Where LangWatch Evals (preview) is not released the default is unchanged
    Given the hosted judge is not released for the project, or is offered as LangWatch Instant (preview)
    And the project has no default model and no enabled model provider
    When a new "langevals/llm_boolean" judge is filled with its defaults
    Then its model is today's default provider model

  @unit
  Scenario: An evaluator LangWatch Evals (preview) does not answer keeps today's default
    Given LangWatch Evals (preview) is released for the project
    And the project has no default model and no enabled model provider
    When a new "ragas/faithfulness" evaluator is filled with its defaults
    Then its model is today's default provider model

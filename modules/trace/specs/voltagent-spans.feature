Feature: VoltAgent traces show their model, tokens and conversation
  As a developer sending VoltAgent traces over OpenTelemetry
  I want LangWatch to read VoltAgent's own attribute names
  So that a trace shows its model, tokens, cost, messages and conversation without a renaming step

  # VoltAgent (@voltagent/core) writes `span.type`, `llm.model`, `llm.messages` and
  # `llm.usage.*` on its model span, the run's summed usage as `ai.model.name` and
  # `usage.*` on its agent span, and `conversation.id` on every span. Its model span
  # holds the usage of one step only, while the agent span holds the whole run, so the
  # agent span is read as an `invoke_agent` report and counted once with the rule in
  # agent-span-token-reports.feature.
  #
  # Limits:
  #   - Not checked: whether a supervisor's agent span includes its subagents' usage.
  #
  # Implementation:
  #   packages/span-normalisation/src/voltagentCanonicaliser.ts

  @unit
  Scenario: A VoltAgent model span shows its model, tokens and messages
    Given a VoltAgent llm span with llm.model, llm.usage and llm.messages
    When it is normalised
    Then it is an llm span with its model, input and output tokens and input messages

  @unit
  Scenario: A VoltAgent agent span reports the usage of its whole run
    Given a VoltAgent agent span with ai.model.name and the run's usage
    When it is normalised
    Then it is an agent span that reports its model calls' usage

  @unit
  Scenario: A VoltAgent trace counts the run's tokens and cost once
    Given a VoltAgent run of two model calls, its agent span and the llm span of one step
    When the trace is folded, in either order
    Then the trace shows the run's tokens, its model and a cost

  @unit
  Scenario: A VoltAgent trace shows its conversation
    Given VoltAgent spans with conversation.id
    When they are normalised
    Then they carry the conversation id LangWatch groups threads by

  @unit
  Scenario: Spans from other frameworks keep their own names
    Given a span from another instrumentation with an llm.model attribute
    When it is normalised
    Then the VoltAgent reader leaves it alone

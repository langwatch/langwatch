Feature: VoltAgent traces show their model, tokens and conversation
  As a developer sending VoltAgent traces over OpenTelemetry
  I want LangWatch to read VoltAgent's own attribute names
  So that a trace shows its model, tokens, cost, messages and conversation without a renaming step

  # VoltAgent (@voltagent/core) writes `span.type`, `llm.model`, `llm.messages` and
  # `llm.usage.*` on its model span, the run's summed usage as `ai.model.name` and
  # `usage.*` on its agent span, and `conversation.id` on every span. The agent span holds
  # the whole run's usage and is read as an `invoke_agent` report, counted once with the
  # rule in agent-span-token-reports.feature. A model span repeats a step of it and is a
  # copy; a title call (`llm.operation` generateTitle) is not in the agent span and reports
  # its own usage. A supervisor's agent span holds only its own calls.
  #
  # Limits:
  #   - The usage of VoltAgent's summary call, and of a run that fails or is aborted, is on
  #     no span, so it is not counted.
  #   - Only the `@voltagent/` scope is read; a custom `instrumentationScopeName` is not.
  #   - A run is priced on its summed tokens, so it can get a model's long-context price
  #     although no single call reached it.
  #   - When an output middleware repeats a run, the agent span keeps the last attempt only,
  #     so the first attempt is not counted.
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
  Scenario: A VoltAgent app that already renames the names is counted once
    Given a VoltAgent run whose app copies the names to LangWatch's before the exporter
    When the trace is folded, in either order
    Then it counts what the same model calls count as plain chat spans

  @unit
  Scenario: The AI SDK's own spans beside VoltAgent's count each model call once
    Given a VoltAgent run that also sends the AI SDK's own model call spans
    When the trace is folded, in any order
    Then it counts what those model calls count on their own

  @unit
  Scenario: A VoltAgent title call counts on top of its run
    Given a VoltAgent run of two steps and a title call
    When the trace is folded
    Then the trace shows the run's tokens plus the title call's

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

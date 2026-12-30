Feature: A trace counts its model calls' tokens and cost once, whatever framework sent it
  As a developer reading a trace, its cost or the analytics charts
  I want the tokens and cost of each model call counted once
  So that an agent span or a usage record that repeats its model calls does not double the total

  # Some frameworks send the usage of a model call twice. AI SDK 7 (@ai-sdk/otel) and
  # Microsoft Agent Framework put the sum of an agent's model calls on its `invoke_agent`
  # span; AG2 sends a `record_usage` span beside each `chat` span with the same usage.
  #
  # An `invoke_agent` span with usage is a report: it restates calls. The trace keeps two
  # running sums per metric, one over model calls and one over reports, and its total is
  # the larger of the two. Sums only grow and adding commutes, so the total does not
  # depend on the order spans arrive in, or on how they are split over requests.
  # AG2 usage records are plain copies, like Codex's echo spans: they count nothing.
  #
  # Limits:
  #   - An agent whose model calls are not traced, next to unrelated traced calls in the
  #     same trace, counts the larger of the two, not both.
  #   - The usage of a failed AG2 call that sits only on its usage record is not counted.
  #   - The per-minute analytics rollup (behind release_event_sourced_analytics_read) is
  #     filled span by span and cannot apply a per-trace rule; it still counts reports.
  #   - Cost by model reads stored spans only. In a trace with both log usage and an agent
  #     report, the log's share lands in the report's model bucket; the buckets still add up.
  #   - Traces stored before this change keep the totals they were stored with.
  #
  # Implementation:
  #   packages/span-normalisation/src/usageRestatementCanonicaliser.ts
  #   modules/trace/contract/src/features/span/span-usage-sums.ts
  #   modules/analytics/process/src/repositories/clickhouse/clickhouse.aggregation-builder.mapper.ts

  @unit
  Scenario: An agent span whose model calls carry the tokens is counted once
    Given an AI SDK 7 trace with an invoke_agent span reporting 8 input and 35 output tokens
    And a chat span under it with 8 input and 35 output tokens
    When the trace is folded, in either order
    Then the trace shows 8 input and 35 output tokens and the chat span's cost once

  @unit
  Scenario: An agent span that is the only one with tokens keeps counting
    Given a trace whose only span with tokens is an invoke_agent span with 8 input and 35 output tokens
    When the trace is folded
    Then the trace shows 8 input and 35 output tokens

  @unit
  Scenario: An agent reporting more than its traced calls counts what it reports
    Given an invoke_agent span reporting 1000 input tokens over two model calls
    And only one chat span, with 600 input tokens
    When the trace is folded
    Then the trace shows 1000 input tokens

  @unit
  Scenario: Nested agents report only their own calls and are counted once
    Given an outer invoke_agent span reporting 18 input tokens for its own two calls
    And an inner invoke_agent span, used as a tool, reporting 9 input tokens
    And three chat spans with 9 input tokens each
    When the trace is folded
    Then the trace shows 27 input tokens

  @unit
  Scenario: The total does not depend on the order spans arrive in
    Given an agent report, a step span and a chat span of one AI SDK 7 call
    When they are folded in every order, one span per request
    Then each order ends with the same tokens, cost, cache and reasoning totals
    And no order shows a total lower than one it showed before

  @unit
  Scenario: A trace with no agent report folds exactly as before
    Given an AI SDK 6 or plain OpenAI trace with no invoke_agent span
    When the trace is folded
    Then its totals are the sum of its spans
    And the trace gets no usage sum attributes

  @unit
  Scenario: Usage lifted from a log still counts once the trace holds an agent report
    Given a trace whose agent report has been folded
    And a log record lifting 5 input and 2 output tokens
    When the log and then a chat span with 8 input and 35 output tokens are folded
    Then the trace shows 13 input and 37 output tokens

  @unit
  Scenario: An agent with untraced calls beside unrelated traced calls counts the larger
    Given an invoke_agent span reporting 1000 input tokens whose calls are not traced
    And an unrelated chat span with 200 input tokens in the same trace
    When the trace is folded
    Then the trace shows 1000 input tokens

  @unit
  Scenario: AG2 usage records are copies of their chat spans
    Given an AG2 chat span with 15 input and 44 output tokens
    And an AG2 record_usage span repeating the same usage
    When the spans are normalised and folded
    Then the record_usage span is marked as a copy
    And the trace shows 15 input and 44 output tokens

  @unit
  Scenario: Agent reports from Copilot stay copies
    Given a Copilot invoke_agent span already marked as a copy
    When it is normalised
    Then it is not marked as a report and counts nothing

  @integration
  Scenario: Cost by model keeps calls in their bucket and gives a report only what calls do not cover
    Given a trace whose agent report is larger than its model calls
    When cost and tokens are grouped by model
    Then each call span keeps its own usage in its model's bucket
    And the agent span's model bucket gets only the difference
    And the buckets add up to the trace total

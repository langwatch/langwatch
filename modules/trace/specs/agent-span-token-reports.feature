Feature: A trace counts its model calls' tokens and cost once, whatever framework sent it
  As a developer reading a trace, its cost or the analytics charts
  I want the tokens and cost of each model call counted once
  So that an agent span or a usage record that repeats its model calls does not double the total

  # Some frameworks send the usage of a model call twice. AI SDK 7 (@ai-sdk/otel) and
  # Microsoft Agent Framework put the sum of an agent's model calls on its `invoke_agent`
  # span; AG2 sends a `record_usage` span beside each `chat` span with the same usage.
  #
  # An `invoke_agent` span with usage is a report: it restates calls. The trace keeps two
  # running sums, one over model calls and one over reports, and counts one side whole:
  # the reports only when they hold more tokens (input, output and cached), else the calls. Tokens
  # and cost always come from the same side, since a report's cost is priced at one model
  # over summed tokens. Sums only grow and adding commutes, so the total does not depend on
  # the order spans arrive in. A cost the framework sent on a report counts when it wins.
  # Usage an older worker added to the total alone stays in it, on both sides.
  # AG2 usage records are plain copies, like Codex's echo spans: they count nothing.
  #
  # Limits:
  #   - An agent whose model calls are not traced, next to unrelated traced calls in the
  #     same trace, counts the side with more tokens, not both.
  #   - An outer agent whose report already includes its inner agent's report is added to
  #     it (AI SDK 7 and Agent Framework report their own calls only).
  #   - An `invoke_agent` span with a cost and no tokens, and an `invoke_workflow` span,
  #     are not reports: their usage adds to the calls, as before.
  #   - The usage of a failed AG2 call that sits only on its usage record is not counted.
  #   - The per-minute analytics rollup (behind release_event_sourced_analytics_read) is
  #     filled span by span and cannot apply a per-trace rule; it still counts reports.
  #   - Cost by model reads stored spans only, never log usage. With an agent report, log
  #     usage the report covers lands in the report's model; log usage beyond it is missing.
  #   - Braided trace totals and the per-span token charts (`spans.metrics.*_tokens`) still
  #     add up every span, as before.
  #   - A log that follows an older worker's spans, in a trace with an agent report, does not
  #     keep what that worker added to the total (it needs a deploy, a report and log usage).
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
    And no order shows fewer tokens than it showed before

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

  @unit
  Scenario: Calls and reports with the same tokens count the calls' tokens and cost
    Given an agent report priced at one model over its summed tokens
    And its two calls, one to a cheap and one to an expensive model, with the same tokens
    When the trace is folded, in any order
    Then the trace shows the calls' tokens and the sum of the calls' own costs

  @unit
  Scenario: A report with more tokens than the calls counts the report's tokens and cost
    Given an agent report with more input plus output tokens than its traced calls
    When the trace is folded
    Then the trace shows the report's tokens and the report's cost, never the calls' cost
    And a cost the framework sent on the report counts when the report wins

  @unit
  Scenario: A trace an older worker added to keeps every call it counted
    Given a trace with an agent report folded by this rule
    And spans a worker without this rule added to the total only
    When a later span is folded by this rule
    Then the total keeps what the older worker added and never goes down

  @unit
  Scenario: The cost per scenario role counts an agent's report once
    Given a scenario role whose agent span reports the usage of its own model call
    When the cost per role is worked out
    Then the role's cost counts that model call once

  @integration
  Scenario: Cost by model takes the counted side's usage, each in its own model
    Given traces whose agent reports win, tie with or lose to their model calls
    When cost and tokens are grouped by model
    Then a trace that counts its calls fills each call's model bucket
    And a trace that counts its reports fills each report's model bucket
    And the buckets add up to the trace totals

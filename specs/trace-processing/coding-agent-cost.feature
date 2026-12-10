Feature: Coding-agent cost, one formula on every surface
  As a customer tracking what my coding agents spend
  I want the terminal footer, the trace header and the Usage tab to state one cost
  So that two screens never disagree about the same session

  Background:
    Given a Claude Code session ingested through OTLP
    And the model price registry carries the provider's published rates

  # Anthropic bills an hour-long cache entry at 2x the input rate and a
  # five-minute entry at 1.25x. The llm_request span states how many tokens
  # were written but not how long they live. The span's own request context
  # states which policy applies: measured against Claude Code, a main-thread
  # request ("interaction") writes hour-long entries and a sub-agent request
  # ("tool") writes five-minute ones. The agent-reported cost drift signal
  # below is what catches the day the provider changes this policy.

  @unit
  Scenario: A main-thread call's cache writes price as hour-long entries
    Given a claude_code.llm_request span whose llm_request.context is "interaction"
    And the span reports cache-write tokens with no lifetime split of its own
    When the span is canonicalised
    Then its cache writes carry the hour-long count
    And every surface prices the call at the amount the provider charged

  @unit
  Scenario: A sub-agent call's cache writes price as five-minute entries
    Given a claude_code.llm_request span whose llm_request.context is "tool"
    When the span is canonicalised
    Then no hour-long count is asserted
    And the call prices its writes at the five-minute rate

  @unit
  Scenario: A main-thread call known only by its query source prices the same way
    Given a claude_code.llm_request span with no llm_request.context attribute
    And the span states a main-thread query source
    When the span is canonicalised
    Then its cache writes carry the hour-long count
    And the trace surfaces and the session fold state one figure for the call

  @unit
  Scenario: A call with no stated context prices its writes conservatively
    Given a claude_code.llm_request span with no llm_request.context attribute
    When the span is canonicalised
    Then no hour-long count is asserted

  @unit
  Scenario: A provider-stated split is never overwritten
    Given a claude_code.llm_request span that already carries an hour-long cache count
    When the span is canonicalised
    Then the provider's own count is kept

  @unit
  Scenario: The session's cost is computed from tokens, same formula as the trace
    Given a Claude Code session with model calls on its llm_request spans
    When the session fold prices the session
    Then the session's cost equals the sum of the same calls priced by the trace pipeline
    And the cost the agent reported about itself is folded into a separate figure

  @unit
  Scenario: The agent-reported figure is kept as a drift signal
    Given the agent reports a cost for a call on its api_request event
    When the session fold applies the event
    Then the reported amount accumulates on the session without touching the computed cost
    # The two figures disagreeing is the alarm: it means either our price
    # registry or the agent's own pricing went stale.

  @unit
  Scenario: A model call's computed and reported figures share one model label
    Given a Claude Code call whose span names the request id "claude-opus-4-8[1m]"
    And whose api_request event names the served model "claude-opus-4-8"
    When the cost-drift canary records both figures
    Then both counters carry the model label "claude-opus-4-8"
    # Otherwise the per-model drift ratio reads the 1M-window share of calls as missing cost.

  # The cost-drift counters count a fact once, keyed on what the session fold
  # dedupes on (tenant:trace:span for a span, tenant:record for a log record),
  # never on the event id each re-append mints. The key lives in the queue's
  # shared Redis staging dedup and survives dispatch for 24 hours: about three
  # times the longest retry chain a job can run (61 overloaded attempts at the
  # ten-minute backoff cap, some eight hours), and far past an OTLP exporter's
  # own re-send window. A re-send after that is counted again.

  @unit
  Scenario: A span contributed twice is counted once in computed cost
    Given a model call's span contributed to its session
    When the same span is contributed again under a new event
    Then the computed-cost counter carries the call's cost once

  @unit
  Scenario: A log contributed twice is counted once in reported cost
    Given an api_request log record contributed to its session
    When the same record is contributed again under a new event
    Then the reported-cost counter carries the record's cost once

  @integration
  Scenario: A span contributed again after the queue window is counted once
    Given a model call's span whose cost-drift job has already run
    When the same span is contributed again more than a minute later
    Then no second cost-drift job is staged

  @integration
  Scenario: A span contributed by two processes is counted once
    Given two worker processes staging onto one shared queue
    When each contributes the same span
    Then the computed-cost counter carries the call's cost once

  @unit
  Scenario: A record with no cost queues no cost job
    Given a span that is not a model call
    And a log record that is not an api_request, or an api_request with no cost
    When each is contributed to its session
    Then no cost-drift job is queued for it, so it holds no day-long dedup key

  @unit
  Scenario: A logs-only agent keeps its reported cost as the session cost
    Given an agent whose telemetry has no spans and reports cost on its api_request events
    When the session fold prices the session
    Then the reported cost is the session's cost
    # With no token-bearing span there is nothing to compute from.

  @unit
  Scenario: Saturated session sets state their bound
    Given a session that touched more traces, sub-agents or files than the fold retains
    When the Usage tab renders the session
    Then each saturated card states the value as a lower bound, not an exact count

  # The Usage tab's cards count the whole session, so its per-call chart reads
  # every turn of the session too, not only the turn that is open. Each turn's
  # read is the one the Terminal tab makes, so opening both tabs reads it once.

  @integration
  Scenario: The per-call chart draws every model call of the session
    Given a session of three turns opened on its last
    When the Usage tab reads the session's calls
    Then the chart holds every turn's model calls in the order the session made them
    And a trace outside any session draws its own calls

  @unit
  Scenario: The per-call chart says when it draws fewer calls than the session made
    Given a session of six model calls whose chart could read only four
    When the Usage tab renders the session
    Then the chart says it draws four of the session's six calls
    And a chart holding every call carries no such note

  @unit
  Scenario: The terminal footer states the session total next to the running figure
    Given a session replay opened on one of many turns
    When the footer renders cost
    Then the running figure covers the loaded steps up to the reader's position
    And the session total comes from the session row, the same source the Usage tab reads

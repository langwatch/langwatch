Feature: Oversized traces are processed lighter, never dropped
  As an operator running multi-tenant trace ingestion on shared infrastructure
  I want a runaway trace (a reused trace_id, an instrumentation loop) to stop
  paying expensive per-span processing once it is clearly pathological
  So that one trace cannot amplify shared work without bound, while every span
  is still stored and the trace stays fully queryable.

  # Why this exists — 2026-05-28 incident follow-up
  #
  # A reused trace_id accumulated tens of thousands of spans. The danger was
  # never the storage (ClickHouse handles volume) — it was the per-span
  # amplifying WORK: re-deriving the trace summary and re-firing every
  # ON_MESSAGE evaluator for each of 26k spans. The fix is to refuse the WORK,
  # never the DATA: past a processing cap a trace is handled lighter, but no
  # span is ever dropped.
  #
  # One shared threshold (MAX_PROCESSED_SPANS) governs both halves, so "this
  # trace is too big to keep processing" is decided in exactly one place:
  #   - the trace-summary and trace-analytics folds stop DERIVING past the cap
  #     (IO, trace name, status, attributes and prompts stay frozen) but keep
  #     counting spans and keep adding up usage, so tokens and cost stay true
  #   - the evaluation trigger stops DISPATCHING evaluations past the same cap
  # Storage is untouched in both cases: every span is persisted regardless.
  #
  # This is NOT a dropping mechanism. Customers can send arbitrarily large
  # traces; we simply stop re-evaluating a runaway one. Lossless memory relief
  # for genuinely-large traces is handled separately (large-payload offload).

  # Storage is a separate projection from evaluation, so skipping evaluation can
  # never skip storage: every span is persisted regardless of trace size. That
  # is the no-drop guarantee — asserted by construction, not gated anywhere.

  Background:
    Given the trace-processing pipeline is running

  Rule: Evaluations stop firing once a trace passes the processing cap

    @unit
    Scenario: Evaluations run for a trace under the processing cap
      Given a trace under the processing cap with enabled monitors
      When a new span arrives for that trace
      Then its enabled evaluations are dispatched

    @unit
    Scenario: Evaluations are skipped for a trace over the processing cap
      Given a trace that has passed the processing cap with enabled monitors
      When a new span arrives for that trace
      Then no evaluation is dispatched for that span
      And the skip is recorded so the oversized trace stays visible

  Rule: Usage keeps adding up past the processing cap

    # A coding agent turn with subagents passes 512 spans routinely. Before this
    # rule the folds froze tokens and cost at the 512th span, so a 753-span
    # trace with 22,119,470 cache-read tokens and 12.15 USD of span cost
    # reported 12,855,250 cache-read tokens and 9.15 USD.

    @unit
    Scenario: The trace summary adds up tokens and cost from spans past the cap
      Given a trace that has passed the processing cap
      When more model call spans with tokens and cost arrive for that trace
      Then the trace summary's prompt, completion, cache read and cache creation tokens include them
      And its total cost includes them
      And its span count counts every span

    @unit
    Scenario: The trace summary keeps its input, output and name frozen past the cap
      Given a trace that has passed the processing cap
      When a span with a different input, output and root name arrives for that trace
      Then the trace summary keeps the input, output and name it had at the cap
      And it adds the span's model to the trace's models
      And its duration and tokens per second stay what they were at the cap

    @unit
    Scenario: The model list stops growing past the cap while usage keeps adding up
      Given a trace that has passed the processing cap and lists as many models as the cap allows
      When a span from another model arrives for that trace
      Then the models list keeps its size with the newest model first
      And the span's tokens are still added

    @unit
    Scenario: The trace analytics row adds up tokens and cost from spans past the cap
      Given a trace that has passed the processing cap
      When more model call spans with tokens and cost arrive for that trace
      Then the trace analytics row's tokens and total cost include them

    @unit
    Scenario: An unstorable span past the cap is only counted
      Given a trace that has passed the processing cap
      When a span whose times cannot be stored arrives for that trace
      Then the span count grows by one and no usage changes

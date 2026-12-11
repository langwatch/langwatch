Feature: Small LangWatchQL reads over a long history
  `traces` and the other latest-in-order views keep one row per key with
  `ORDER BY key, version DESC LIMIT 1 BY key` over a subquery that selects every view column
  (analytics ADR-006). A caller's time filter cannot reach through it, so a small read pays for
  the project's whole history and payload size (langwatch/langwatch#10227). These scenarios record
  what one small question costs on each relation, sent as the service sends it, under the shipped
  limits.

  Background:
    Given a project with six months of traces and coding-agent events, every row written twice
    And each trace carrying a few KB of input, output and attributes
    And fifty of each written within the last day

  @integration
  Scenario: Small reads on latest-in-order views cost more than FINAL or trace_metrics over a long history
    When a one-day read of TraceId and TotalDurationMs runs on traces as provisioned, on traces read with FINAL and on trace_metrics
    And a one-day read of one Attributes key runs on traces as provisioned and on traces read with FINAL
    Then every read returns the latest version of each recent trace
    And for both questions the FINAL read peaks lower than the LIMIT 1 BY read, median of three runs
    And the trace_metrics read peaks lower than the LIMIT 1 BY read, median of three runs
    And each read's peak memory and rows read are printed from the query log

  @integration
  Scenario: A small recent read on coding_session_events returns the latest versions over a long history
    When a one-day read of RecordId with CostUsd, and one of an Attributes key, runs on coding_session_events
    Then each read returns the latest version of each recent event
    And its peak memory and rows read are printed beside the trace reads

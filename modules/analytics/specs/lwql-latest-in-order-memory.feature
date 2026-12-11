Feature: Small LangWatchQL reads over a long history
  `traces` and the other latest-in-order views keep one row per key with
  `ORDER BY key, version DESC LIMIT 1 BY key` over a subquery that selects every view column
  (analytics ADR-006). A caller's time filter cannot reach through it, so today a small read on
  `traces` reads every version of the project's history and peaks above the same read with FINAL
  or on trace_metrics (langwatch/langwatch#10227). These scenarios record what one small question
  costs on each relation, sent as the service sends it, under the shipped limits, and hold the
  target that issue's AC1 sets: cost follows the columns and range read, not the history.

  Background:
    Given a project with six months of traces and coding-agent events, every row written twice
    And each trace carrying a few KB of input, output and attributes
    And fifty of each written within the last day

  @integration
  Scenario: Small reads on traces as provisioned, with FINAL and on trace_metrics are measured over a long history
    When a one-day read of TraceId and TotalDurationMs runs on traces as provisioned, on traces read with FINAL and on trace_metrics
    And a one-day read of one Attributes key runs on traces as provisioned and on traces read with FINAL
    Then every read returns the latest version of each recent trace
    And both reads of each compared pair answer within the shipped memory cap, without refusal or server error
    And each read's peak memory and rows read are measured from the query log (also printed as a table for reading)

  # Known failing until langwatch/langwatch#10227 AC1 is fixed: its test is `it.fails` and flips to `it`.
  @integration
  Scenario: A small read on traces as provisioned costs no more than FINAL or trace_metrics over a long history
    When a one-day read of TraceId and TotalDurationMs runs on traces as provisioned, on traces read with FINAL and on trace_metrics
    And a one-day read of one Attributes key runs on traces as provisioned and on traces read with FINAL
    Then for both questions traces as provisioned reads no more rows than the FINAL read and peaks no more than 10% higher, median of three runs
    And on the scalar question traces as provisioned reads no more rows than trace_metrics and peaks no more than 10% higher, median of three runs

  @integration
  Scenario: A small recent read on coding_session_events returns the latest versions over a long history
    When a one-day read of RecordId with CostUsd, and one of an Attributes key, runs on coding_session_events
    Then each read returns the latest version of each recent event
    And its peak memory and rows read are measured from the query log, as for the trace reads

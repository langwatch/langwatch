Feature: Observability ops functions
  platform.metric_rate answers the rate of one allowlisted Prometheus counter, summed by its
  allowlisted labels, so an agent keeping the PII redaction alerts in step sees how often a counter
  moved. For an allowlisted histogram it answers, per step and per label values, the count, the
  median, the p99 and the upper bound of the bucket the slowest observation fell in, so an agent
  sees how long PII model calls waited for a slot and how long a PII check took. The module
  writes the PromQL; no caller text reaches Prometheus. Grafana's alert rules are not read here:
  the grafana-sync workflow publishes their metadata as a CI artifact.
  Counters of the hand-offs a queue refused, and of the projections rebuilt from their event
  history, say which lane caused heavy history reads, and why. Counters of the requests sent to
  langevals, and of the batches Presidio analysed, say whether anything still needs langevals.
  ADR-202, amendments 2026-12-04, 2026-12-09, 2026-12-24 and 2026-12-27.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey

  @integration
  Scenario: platform.metric_rate answers the rate of an allowlisted counter by its label
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus holds "pii_redaction_model_fallbacks_total" with reasons "timeout" and "busy"
    When the agent calls "platform.metric_rate" for "pii_redaction_model_fallbacks_total" over 1 hour with a 5 minute step
    Then Prometheus is asked "sum by (reason) (rate(pii_redaction_model_fallbacks_total[5m]))" over that hour
    And it answers one series per reason with its times and per-second rates

  @unit
  Scenario Outline: Each allowlisted counter is summed by its own labels
    When the query for "<metric>" is written
    Then it sums by "<labels>"

    Examples:
      | metric                              | labels                                    |
      | pii_redaction_model_fallbacks_total | reason                                    |
      | pii_redaction_model_pressure_total  | kind                                      |
      | pii_evaluation_model_failures_total | reason                                    |
      | pii_presidio_calls_total            | level                                     |
      | langevals_requests_total            | kind, evaluator                           |
      | es_handoff_total                    | pipeline_name, lane_name, reason, outcome |
      | es_projection_rebuild_total         | projection_name, reason                   |
      | es_fold_refold_on_miss_total        | projection_name, outcome                  |

  @integration
  Scenario: platform.metric_rate answers projection rebuilds by projection and reason
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus holds "es_projection_rebuild_total" for projection "traceSummary" and reason "missed_handoff"
    When the agent calls "platform.metric_rate" for "es_projection_rebuild_total"
    Then it answers one "traceSummary/missed_handoff" series with its times and per-second rates

  @integration
  Scenario: platform.metric_rate answers that nothing calls langevals
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus holds "langevals_requests_total" at a rate of 0 for each kind of request
    When the agent calls "platform.metric_rate" for "langevals_requests_total"
    Then it answers one series per kind, each at 0 for the whole window

  @unit
  Scenario: A label that holds code names keeps them, and nothing shaped like an id
    Given a counter whose lane label holds names registered in code
    When Prometheus answers "traceSummary", "pm:automations", "pm:simulation_run_execution", "pm:project_1a2b" and "project_1A2b"
    Then the first three are answered as they are, and the last two read "other"
    And a camel case value under any other label still reads "other"

  @integration
  Scenario: platform.metric_rate answers a histogram's count, median, p99 and longest bucket
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus holds "pii_redaction_model_slot_wait_milliseconds" for context "split" and outcome "granted"
    And a series that also carries "pod"
    When the agent calls "platform.metric_rate" for "pii_redaction_model_slot_wait_milliseconds" over 1 hour with a 5 minute step
    Then Prometheus is asked the count with increase() and the 0.5, 0.99 and 1 quantiles of the bucket rates, grouped by "le", "context" and "outcome"
    And it answers one "split/granted" series with count, p50Ms, p99Ms and maxBucketMs per time
    And a figure Prometheus answered NaN reads as null at that time
    And the series carrying "pod" is withheld and counted

  @unit
  Scenario: Each allowlisted histogram is asked for its count, median, p99 and longest bucket
    When the queries for "<metric>" are written
    Then they group by "<labels>" and read only "<selector>"

    Examples:
      | metric                                     | labels           | selector                                                         |
      | pii_redaction_model_slot_wait_milliseconds | context, outcome | every series                                                     |
      | evaluation_duration_milliseconds           | evaluator_type   | evaluator_type "pii_redaction_model" or "presidio/pii_detection" |

  @unit
  Scenario: A histogram's label values are joined, and a known evaluator type is kept
    Given Prometheus answers slot wait series for "split" and "granted", and two outcomes that are not plain words
    When the metrics answer is read
    Then the series read "split/granted" and "split/other", the two others combined by their larger value
    And the evaluator type "presidio/pii_detection" keeps its slash

  @unit
  Scenario: A histogram's figures line up by time, null where a step saw nothing
    Given the count answered two times and the quantiles only the first
    When the figures are lined up
    Then each figure holds one value per time, null where it had no point

  @integration
  Scenario: platform.metric_rate refuses a counter that is not allowlisted, or free PromQL
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    When the agent calls "platform.metric_rate" for "up", for a histogram's "_bucket" series, with a "quantile" field, or with a "query" field
    Then it is refused with "staff_function_bad_input"
    And Prometheus is never asked

  @integration
  Scenario: platform.metric_rate refuses an organization or project label
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    When the agent calls "platform.metric_rate" naming an organization, a project or a label to sum by
    Then it is refused with "staff_function_bad_input"
    And Prometheus is never asked

  @integration
  Scenario: platform.metric_rate refuses a window or step out of bounds
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    When the agent calls "platform.metric_rate" over 1 minute, over 8 days, with a 10 second step, or with more than 1,000 points (a window of n steps holds n + 1)
    Then it is refused with "staff_function_bad_input"

  @unit
  Scenario: A series answered with any other label is left out
    Given Prometheus answers a series that also carries "organization_id"
    When the metrics answer is read
    Then that series is left out and counted as withheld

  @unit
  Scenario: A label value that is not a plain word reads as other
    Given Prometheus answers a series whose reason holds a space or an id
    When the metrics answer is read
    Then its label value reads as "other", summed with any other "other"

  @integration
  Scenario: platform.metric_rate answers not configured without a Prometheus address
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And the deployment names no Prometheus query address
    When the agent calls "platform.metric_rate"
    Then it is refused with "staff_observability_not_configured" for "prometheus"

  @integration
  Scenario: platform.metric_rate follows no redirect
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus answers the read with a redirect to another address
    When the agent calls "platform.metric_rate"
    Then it is refused with "staff_observability_store_unavailable" and reason "redirected"
    And the other address is never asked

  @integration
  Scenario: A Prometheus that refuses or fails answers by reason, never its own words
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus answers 401 with a message, 500, or an answer that is not JSON
    When the agent calls "platform.metric_rate"
    Then it is refused with "staff_observability_store_unavailable" and reason "refused", "failed" or "unreadable"
    And the refusal holds none of Prometheus's words

  @integration
  Scenario: A Prometheus answer past the byte cap or the timeout is refused
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    And Prometheus answers more bytes than one read takes, or never answers
    When the agent calls "platform.metric_rate"
    Then it is refused with "staff_observability_store_unavailable" and reason "too_large" or "timeout"

  @unit
  Scenario: The Prometheus address is a scheme, a host and a port only
    Given PROMETHEUS_QUERY_ENDPOINT with a path, a query, credentials or another scheme
    When the configuration is read
    Then the deployment refuses to start, naming the setting

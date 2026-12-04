Feature: Observability ops functions
  platform.metric_rate answers the rate of one allowlisted Prometheus counter, summed by its one
  allowlisted label, so an agent keeping the PII redaction alerts in step sees how often a counter
  moved. The module writes the PromQL; no caller text reaches Prometheus. Grafana's alert rules
  are not read here: the grafana-sync workflow publishes their metadata as a CI artifact.
  ADR-202, amendment 2026-12-04.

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
  Scenario Outline: Each allowlisted counter is summed by its own label
    When the query for "<metric>" is written
    Then it sums by "<label>"

    Examples:
      | metric                              | label  |
      | pii_redaction_model_fallbacks_total | reason |
      | pii_redaction_model_pressure_total  | kind   |
      | pii_evaluation_model_failures_total | reason |

  @integration
  Scenario: platform.metric_rate refuses a counter that is not allowlisted, or free PromQL
    Given a redeemed "ops:read" session naming "platform.metric_rate"
    When the agent calls "platform.metric_rate" for "up", or with a "query" field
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

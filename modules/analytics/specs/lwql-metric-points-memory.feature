Feature: A metric_points read costs what its window holds, not the tenant's history
  `metric_points` kept one row per point with an in-tuple dedup whose subquery grouped every point
  the tenant ever wrote, on every read, whatever window the read asked for. A dashboard's week of
  metric points then peaked with the history and was refused at the 1 GB cap from about four
  million points. The view now reads its source with FINAL, which collapses on the same key and
  version (ADR-082, amendment 2026-12-15), so a read costs the window it reads.

  Background:
    Given tenants exporting fifty OpenTelemetry metric series a point a minute: sums, a gauge and a histogram
    And each holding the same last week behind none, three or seven older weeks

  @integration
  Scenario: A dashboard's week of metric points is read within the memory cap however long the history
    When each tenant's dashboard reads its week of usage per hour and metric from metric_points as the service sends it
    Then every read answers under the shipped 1 GB cap and within the suite's memory budget
    And the peak with eight weeks of history is less than twice the peak with one
    And the read with eight weeks of history reads about its week of rows, not the history

  @integration
  Scenario: A metric_points read with no time bound answers within the memory cap where no window is required
    Given a deployment that does not require a time window on metric_points (ADR-010's flag off)
    When the tenant with eight weeks of history reads the latest gauge value of each series with no time bound
    Then the read answers under the shipped 1 GB cap with one row per gauge series

  @integration
  Scenario: A retried or replayed metric point is counted once
    Given a tenant whose week holds every seventh point retried a minute later with other values, and every eleventh replayed unchanged, before any merge
    When its dashboard reads its week of usage and of histograms from metric_points
    Then both answers equal those of a tenant whose week holds each point once

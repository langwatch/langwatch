Feature: A metric_points read keeps each point once without grouping the tenant's history
  `metric_points` kept one row per point with an in-tuple dedup whose subquery grouped every point
  the tenant ever wrote. A bounded read now goes to the floored twin (analytics ADR-005), which
  groups only its window; a read with no time bound still grouped the whole history and was refused
  at the 1 GB cap from about four million points, and a point replayed with the same version
  counted twice until a merge. The view now reads its source with FINAL, which collapses on the
  same key and version, and its twin floors before the merge (ADR-082, amendment 2026-12-15).

  Background:
    Given tenants exporting twenty OpenTelemetry metric series a point a minute: sums, a gauge and a histogram
    And one holding one week of points and one holding eight
    And the shipped memory cap scaled to 400 MB, as twenty series are to the fifty it is sized for

  @unit
  Scenario: metric_points reads FINAL, and its floored twin floors before the merge
    When the metric_points view and its floored twin are provisioned
    Then the view reads metric_data_points with FINAL and no IN subquery
    And the twin filters TimeUnixMs on its bound in PREWHERE, before FINAL merges the versions

  @integration
  Scenario: A dashboard's week of metric points is read within the memory cap however long the history
    When each tenant's dashboard reads its week of usage per hour and metric from metric_points as the service sends it
    Then every read answers under the scaled cap and within the suite's memory budget
    And the peak with eight weeks of history is less than twice the peak with one
    And the read with eight weeks of history reads about its week of rows, not the history

  @integration
  Scenario: A metric_points read with no time bound answers within the memory cap where no window is required
    Given a deployment that does not require a time window on metric_points (ADR-010's flag off)
    When the tenant with eight weeks of history reads the latest gauge value of each series with no time bound
    Then the read answers under the scaled cap with one row per gauge series

  @integration
  Scenario: A retried or replayed metric point is counted once
    Given a tenant whose week holds every seventh point accepted again a minute later at a lower version, its values shifted so a wrong survivor would show
    And every eleventh point replayed unchanged at the same version, both before any merge
    When its dashboard reads its week of usage and of histograms from metric_points
    Then both answers equal those of a tenant whose week holds each point once

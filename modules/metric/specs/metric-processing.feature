# See ../adrs/001-metric-processing-boundary.md

Feature: Canonical OTLP metric processing
  As an OpenTelemetry metric producer
  I want data points canonicalised and durably projected
  So that series and rollups remain queryable across retries

  @unit
  Scenario: Valid OTLP points become canonical durable events
    Given an OTLP metric request containing valid gauge, sum, histogram, or summary points
    When process composition prepares and records the points
    Then each accepted point has deterministic 64-hex series and point IDs
    And the pipeline emits `lw.obs.metric.data_point_received` events for the `metric` aggregate
    And metricDataPointStorage projects canonical points to `metric_data_points` and `metric_usage_estimates`

  @unit
  Scenario: Invalid metric points use partial success
    Given an OTLP metric request containing valid points and malformed or unsupported sibling points
    When the Metric service prepares the request
    Then valid points are accepted
    And invalid points are counted as permanent rejections
    And the response preserves the existing partial-success error mapping

  @integration
  Scenario: Metric projections preserve the four existing tables and rollup width
    Given a canonical metric data point for a known series
    When the metric event projections process it
    Then metricDataPointStorage writes `metric_data_points` and `metric_usage_estimates`
    And metricSeriesCatalog writes `metric_series`
    And metricTimeRollup writes `metric_time_rollups`
    And rollup buckets remain 30 seconds wide

  @unit
  Scenario: Canonical metric identity and retries are stable
    Given the same tenant submits the same canonical metric point twice
    When durable metric processing is retried after a persistence failure
    Then the series ID, point ID, event version, aggregate identity, and tenant-scoped idempotency key are unchanged
    And the retry can persist the point without creating a second logical point

  @unit
  Scenario: A valid exemplar requests Trace correlation only
    Given a canonical metric point has a valid exemplar trace and span ID
    When process composition dispatches its metric correlation
    Then Trace receives only the metric-correlation contract
    And Trace owns the trace correlation fold rather than Metric owning trace persistence

  @unit
  Scenario: Missing or invalid exemplars do not call Trace
    Given a canonical metric point has no valid exemplar trace and span ID
    When the Metric pipeline processes it
    Then the point and its metric projections remain durable
    And no Trace correlation is requested

  @unit
  Scenario: A cumulative series' usage in a period is what it grew by
    Given a cumulative series with points before, inside and after a period
    When its increase inside the period is read
    Then the last value before the period is subtracted from the last value inside it
    And a value lower than the one before it counts whole, as the exporter restarted from zero
    And a point stored twice counts once
    And a series with no point inside the period is left out

  @integration
  Scenario: ClickHouse answers the same cumulative increases as the memory store
    Given cumulative points stored in ClickHouse before, inside and after a period
    When their increases inside the period are read
    Then every series reads the increase the memory store answers

  @unit
  Scenario: Dropped content is in no stored data point
    Given a project whose privacy policy drops an attribute
    When the Metric service prepares a point carrying it
    Then the prepared point and its series have no copy of it

  @unit
  Scenario: The drop rules see every resource of a metric request together
    Given a request with the metrics of two hosts
    When the Metric service prepares it
    Then the drop rules are applied once, to both resources

  @unit
  Scenario: A metric request whose drop rules cannot be read is refused whole
    Given a project whose privacy policy cannot be read
    When a metric request arrives
    Then nothing is stored and it answers unavailable so the sender retries

  @integration
  Scenario: Stored metric points are counted by the content fields they hold
    Given a project's metric points, some holding error text, one of them sent twice
    When the points holding a field looked for are counted from a day on
    Then each scope, metric and set of fields has its count, its count since the change and its oldest date
    And a point without such a field and one from before that day are not counted

  @unit
  Scenario: Metric points in too many groups are not summed
    Given a project whose metric points fall into more than 5,000 groups of scope, metric and fields
    When its kept metric content is counted
    Then the count is refused, as the sum of a cut list would be too low

  @unit
  Scenario: Kept metric content counts only points that hold a dropped field
    Given metric points of which some hold a dropped field
    When a project's kept metric content is counted
    Then only those are counted, with their oldest date

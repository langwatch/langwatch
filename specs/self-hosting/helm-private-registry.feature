Feature: The Helm chart runs from a private registry
  A cluster without internet pulls every image from its own registry, so each image the chart
  or one of its subcharts starts must have a value that names it.

  @integration
  Scenario: Every chart image can come from a private registry
    Given every image value points at one private registry
    And every optional workload is on, replicated ClickHouse and the upgrade hooks included
    When the chart renders an upgrade
    Then no container names an image from another registry

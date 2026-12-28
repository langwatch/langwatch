Feature: The self-hosting docs quote the sizes the chart renders
  As someone installing LangWatch on my own cluster,
  I want the sizes on the docs pages to match the chart,
  so that the cluster I provision can run the profile I picked.

  # Bound by modules/evaluation/process/src/__tests__/helm-documented-sizes.unit.test.ts,
  # which renders the chart with each profile and reads the docs pages.

  @unit
  Scenario: The sizing documentation quotes the profile it is describing
    Given someone provisioning a cluster reads the sizing page to decide how big to make it
    When a profile changes what any component asks for
    Then every replica count, CPU, memory and storage figure on that page matches the chart rendered with the profile it names
    And each profile's total, the PII model's addition, the defaults table and the Redis limit in the throughput table match the render
    And the per-profile totals on the Helm install page and the dev figure on the self-hosting overview match the render too

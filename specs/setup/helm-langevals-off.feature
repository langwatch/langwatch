Feature: The Helm chart installs LangWatch without langevals
  As someone installing or upgrading LangWatch with Helm
  I want the chart to leave langevals out and still accept my old values
  so that an upgrade neither fails nor runs a service LangWatch no longer calls.

  # Rendered by charts/langwatch/tests/e2e-overlays.sh.

  @e2e
  Scenario: A default install runs no langevals and sets no address for it
    Given the chart's default values
    When the chart renders
    Then there is no langevals Deployment, Service or PodDisruptionBudget
    And no container gets LANGEVALS_ENDPOINT

  @e2e
  Scenario: Values written for langevals still render
    Given a values file that sets langevals.replicaCount, langevals.resources, images.langevals and app.upstreams.langevals.port
    When the chart renders
    Then it renders without langevals

  @e2e
  Scenario: An operator can still run langevals or point at their own
    Given langevals.enabled is true, or app.upstreams.langevals.name names a service
    When the chart renders
    Then LANGEVALS_ENDPOINT is that service's address on the app and the workers

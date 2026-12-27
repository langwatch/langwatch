Feature: The Helm chart has no langevals and accepts the values written for it
  As someone upgrading LangWatch with Helm
  I want the chart to accept the langevals values in my file and ignore them
  so that the upgrade succeeds before I have cleaned up my values.

  # Rendered by charts/langwatch/tests/e2e-overlays.sh, with the old values in
  # charts/langwatch/tests/values-old-langevals.yaml.

  @e2e
  Scenario: A default install has no langevals object and no address for it
    Given the chart's default values
    When the chart renders
    Then no object is named after langevals
    And no container gets LANGEVALS_ENDPOINT

  @e2e
  Scenario: Values written for langevals change no object
    Given values that set langevals.enabled to true, other langevals keys, images.langevals and app.upstreams.langevals
    When the chart renders
    Then it renders the same objects as without those values
    And only the stored-objects upgrade fingerprint, a hash of every value, differs

  @e2e
  Scenario: The release notes name langevals only when its values are still set
    Given the release's values set langevals, images.langevals or app.upstreams.langevals
    When the release notes render
    Then one note says LangWatch runs its evaluators itself and names the values to remove
    And the note is absent when none of them is set

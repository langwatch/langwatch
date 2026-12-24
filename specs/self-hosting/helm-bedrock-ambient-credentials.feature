Feature: Bedrock ambient credentials on a Helm install

  A Bedrock provider with no saved access key pair is refused unless the
  deployment sets BEDROCK_UNSAFE_ALLOW_AMBIENT_CREDENTIALS. The app, the
  workers, the NLP service and the gateway each read it, so the chart sets
  it on all of them from one value.

  # Bindings: charts/langwatch/tests/bedrock-ambient-credentials.sh (the
  # "render + assertions" job in .github/workflows/langwatch-chart.yml).

  @unit
  Scenario: Bedrock ambient credentials stay off on every component by default
    Given an install that leaves global.bedrockAmbientCredentials unset
    When the chart renders
    Then the app, the workers, the NLP service and the gateway get "false"

  @unit
  Scenario: One global value turns Bedrock ambient credentials on for every component
    Given an install that sets global.bedrockAmbientCredentials to true
    When the chart renders
    Then the app, the workers, the NLP service and the gateway get "true"

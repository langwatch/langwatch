Feature: LangWatch starts without langevals
  As someone running LangWatch on my own servers
  I want an install without the langevals service to start and stay quiet about it
  so that I can remove the service when I choose to.

  # The chart, the compose file and npx leave langevals out:
  # specs/setup/helm-langevals-off.feature, specs/self-hosting/compose-network-exposure.feature
  # and specs/npx-installer/03-services.feature.

  @unit
  Scenario: A leftover LANGEVALS_ENDPOINT is logged once at boot
    Given LANGEVALS_ENDPOINT is still set from an earlier version
    When a LangWatch process starts
    Then it starts
    And one log line says LangWatch no longer needs langevals and the variable can be removed

  @unit
  Scenario: Without LANGEVALS_ENDPOINT the boot says nothing about it
    Given LANGEVALS_ENDPOINT is not set
    When a LangWatch process starts
    Then it starts without a log line about langevals

  @integration
  Scenario: No banner asks for LANGEVALS_ENDPOINT
    Given LANGEVALS_ENDPOINT is not set and LANGWATCH_NLP_SERVICE is
    When a member opens any page
    Then no banner says that evaluations are off

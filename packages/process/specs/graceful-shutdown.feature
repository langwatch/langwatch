Feature: Peer APIs outlive the handlers that call them

  Shutdown must not close the feature API bindings under a handler that is
  still running: its next peer call would fail and its work would be lost.

  @unit
  Scenario: Peer APIs stay open until tracked application handlers settle during shutdown
    Given an application handler that keeps running after its response was cut
    When the server shuts down
    Then the handler's peer calls still succeed
    And the peer APIs close once the handler has settled

  @unit
  Scenario: A handler that never settles holds teardown only as long as the deadline allows
    Given an application handler that never settles
    When the wait the shutdown deadline leaves runs out
    Then the components stop and the wait is logged

  @unit
  Scenario: The application drain follows the configured queue drain
    Given a configured queue drain
    When the application drain and its phase ceiling are derived
    Then both follow the queue drain, and fall back to the defaults without one

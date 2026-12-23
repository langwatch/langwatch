Feature: LANGY_INTERNAL_SECRET rotates without refused calls
  As the operator of a LangWatch install
  I want a previous value beside LANGY_INTERNAL_SECRET
  So that rolling a new value never refuses calls between pods on different values

  # The app and the workers send LANGY_INTERNAL_SECRET as a Bearer token to the
  # agent, and the agent sends it back on the control plane's internal Langy
  # routes. While LANGY_INTERNAL_SECRET_PREVIOUS is set, every side accepts it
  # beside the current value; senders always use the current value.
  # The control plane's door is covered in
  # packages/api/specs/transport-declaration-split.feature.

  @unit
  Scenario: The agent accepts the previous internal secret while it rotates
    Given the agent runs with LANGY_INTERNAL_SECRET and LANGY_INTERNAL_SECRET_PREVIOUS set
    When the control plane calls a worker route with either value as its Bearer token
    Then the agent admits the call
    And a call with any other value is refused as unauthorized
    And with no previous value set, the retired value is refused
    And a previous value shorter than 32 characters, such as "unset", is ignored

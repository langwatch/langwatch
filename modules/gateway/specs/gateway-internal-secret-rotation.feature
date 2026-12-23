Feature: Rotating the gateway internal secret without downtime
  The gateway and the control plane sign every internal call with
  LW_GATEWAY_INTERNAL_SECRET. A rotation rolls pods one at a time, so for a
  while some pods hold the old value and some the new one. Each side
  therefore also accepts LW_GATEWAY_INTERNAL_SECRET_PREVIOUS when it is set,
  and always signs with LW_GATEWAY_INTERNAL_SECRET.

  The rotation runs in three rolls: set the new value as the previous one,
  then swap the two, then clear the previous one. After each roll every pod
  accepts what every other pod signs with.

  The gateway side of these rules is in specs/ai-gateway/gateway-service.feature.

  @unit
  Scenario: the control plane accepts internal calls signed with the current or the previous internal secret
    Given the control plane has an internal secret and a previous internal secret
    When a gateway call arrives signed with either of them
    Then the control plane admits it as the gateway's internal caller

  @unit
  Scenario: the control plane refuses internal calls signed with any other secret during a rotation
    Given the control plane has an internal secret and a previous internal secret
    When a gateway call arrives signed with a third secret
    Then the control plane refuses it as invalid_signature

  @unit
  Scenario: the control plane ignores a previous internal secret shorter than the minimum length
    Given the previous internal secret is set to a placeholder such as "unset"
    When a gateway call arrives signed with that placeholder
    Then the control plane refuses it as invalid_signature
    And a call signed with the current internal secret is still admitted

  @unit
  Scenario: without a previous internal secret the control plane accepts the current one only
    Given the previous internal secret is empty
    When a gateway call arrives signed with any secret other than the current one
    Then the control plane refuses it as invalid_signature

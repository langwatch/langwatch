Feature: The gateway keeps its pooled control plane connections safe to reuse
  The gateway keeps idle connections to the control plane open, so most calls
  skip the handshake. The control plane closes a connection it has not seen used
  for 65 seconds. A call sent just as that happens gets no answer at all, and a
  guardrail check without an answer refuses the customer's request with a 503.

  The gateway therefore drops an idle connection first. A control plane that
  restarts can still close one early, so a call that only reads is sent once more
  when its reused connection closed before any byte of an answer. A call that
  changes or charges something is never sent twice.

  @unit
  Scenario: the gateway drops an idle control plane connection before the control plane does
    Given the control plane keeps an idle connection for 65 seconds
    Then the gateway keeps one for less than that, with seconds to spare
    And every client the gateway calls the control plane with has that limit

  @unit
  Scenario: a guardrail check sent on a connection the control plane just closed still gets its verdict
    Given the gateway holds an idle connection that the control plane closes as the next check is sent
    When a guardrail checks a request, a reply or a part of a streamed reply
    Then the check is sent once more and its verdict is used

  @unit
  Scenario: a key lookup sent on a connection the control plane just closed still finds the key
    Given the gateway holds an idle connection that the control plane closes as the next key lookup is sent
    When a key is resolved
    Then the lookup is sent once more and the key is found

  @unit
  Scenario: the second send is signed anew
    Given the control plane accepts the nonce of a signed call once
    When a guardrail check is sent a second time
    Then the second send carries a nonce of its own

  @unit
  Scenario: a guardrail check is sent a second time only once
    Given the control plane closes every connection without an answer
    When a guardrail check is sent on a reused connection
    Then it is sent twice in all and then fails

  @unit
  Scenario: a guardrail check whose answer had begun is not sent again
    Given the control plane closes the connection in the middle of its answer
    When a guardrail check is sent on a reused connection
    Then it fails without a second send

  @unit
  Scenario: a guardrail check that ran out of time is not sent again
    Given the control plane does not answer before the check's time is up
    When a guardrail check is sent on a reused connection
    Then it fails without a second send

  @unit
  Scenario: a call that changes or charges something is not sent again
    Given the gateway holds an idle connection that the control plane closes as the next call is sent
    When the gateway refreshes a Codex token, reserves a realtime session or calls a LangWatch model
    Then the call fails without a second send

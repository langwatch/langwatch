Feature: Every gateway internal call leaves a record
  The gateway's signed calls to /api/internal/gateway/* hand out provider
  configuration, Codex tokens and billing data. Each call, admitted or
  refused, must leave enough behind to tell who made it: the address it came
  from, its user agent, the Cloudflare ray id when there is one, and the node
  id the gateway names itself with (X-LangWatch-Gateway-Node). A refusal on
  logger langwatch:gateway-internal is what the platform's paging alert reads
  (a Grafana rule kept in the platform repository, not shipped by the app), so
  the door's own refusals must carry their code.

  @unit
  Scenario: a refused signed call logs its code, address, user agent and cf-ray
    Given a gateway internal call signed with the wrong secret
    And it carries a user agent, a cf-ray header and a gateway node id
    When the door refuses it as invalid_signature
    Then langwatch:gateway-internal writes a warn line with code invalid_signature
    And the line carries the client address, the user agent, the cf-ray header and the node id

  @unit
  Scenario: an admitted call logs one info line with its node
    Given a gateway internal call signed with the current secret
    When the door admits it
    Then langwatch:gateway-internal writes an info line with code admitted, the path and the node id

  @unit
  Scenario: the admitted caller names the gateway node it declared
    Given a gateway internal call signed with the current secret and naming node gw-node-1
    When the door admits it
    Then the internal credential names secret gateway-internal and caller node gw-node-1

  @integration
  Scenario: a Codex refresh writes an audit row naming the gateway node
    Given a signed Codex refresh from gateway node gw-node-1
    When the control plane answers it
    Then an audit row gatewayInternal.codexRefresh is written
    And the row names the gateway-internal secret and caller node gw-node-1

  @integration
  Scenario: a spend batch writes an audit row naming the gateway node
    Given a signed spend batch from gateway node gw-node-1
    When the control plane accepts it
    Then an audit row gatewayInternal.spendCommands is written
    And the row names the gateway-internal secret and caller node gw-node-1

  @unit
  Scenario: an internal call's audit row is written as its secret and node
    Given a REST audit row for a call admitted by the gateway-internal secret from node gw-node-1
    When the API door's audit sink records it
    Then the audit log entry's user is internal:gateway-internal
    And its metadata names internalSecretName gateway-internal and callerNode gw-node-1

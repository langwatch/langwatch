Feature: The control plane seals secret-bearing answers and checks one-time signatures
  The config answer and the Codex refresh answer carry provider credentials,
  the trace export token and A2A upstream headers. The control plane seals
  them to the X25519 key the gateway offers in X-LangWatch-Gateway-Sealing-Keys,
  so the shared signing secret alone yields only ciphertext. Internal calls
  also carry a v2 signature over the raw query and a one-time nonce. During
  the rollout older gateways keep today's answers until the operator turns on
  LW_GATEWAY_INTERNAL_STRICT. Decision: ADR-224 decisions 7 to 9.

  @unit
  Scenario: the config answer is sealed to the key the gateway offers
    Given the control plane holds a sealing public key
    And a config ask offers that key's id
    When the control plane answers the config ask
    Then the answer body is only a sealed envelope naming that key id
    And opening it with the matching private key gives the plain config bound to the virtual key id

  @unit
  Scenario: a config ask that offers no matching key gets the plain answer while strict is off
    Given the control plane holds a sealing public key and strict is off
    When a config ask offers no key id or another key's id
    Then the answer is the plain config

  @unit
  Scenario: a strict control plane refuses a config ask that offers no matching key
    Given the control plane holds a sealing public key and strict is on
    When a config ask offers no matching key id
    Then the control plane refuses it with status 403 as sealing_required and sends no config

  @unit
  Scenario: sealing leaves the ETag and the not-modified answer unchanged
    Given a sealed config answer with its ETag
    When the gateway revalidates with that ETag
    Then the control plane answers 304 with the same ETag

  @unit
  Scenario: the Codex refresh answer is sealed to the key the gateway offers
    Given the control plane holds a sealing public key
    And a Codex refresh ask offers that key's id
    When the control plane answers it
    Then the answer body is only a sealed envelope bound to the provider row id

  @unit
  Scenario: a strict control plane refuses a Codex refresh ask that offers no matching key
    Given the control plane holds a sealing public key and strict is on
    When a Codex refresh ask offers no matching key id
    Then the control plane refuses it with status 403 as sealing_required and refreshes nothing
    And the gateway does not read that refusal as an expired Codex session

  @unit
  Scenario: a Codex refresh ask that offers no matching key gets the plain answer while strict is off
    Given the control plane holds a sealing public key and strict is off
    When a Codex refresh ask offers no key id
    Then the answer is the plain access token and account id

  @integration
  Scenario: the internal routes carry the offered sealing key to the config and Codex refresh answers
    Given the internal routes are mounted with a sealing public key
    When a signed config ask and a signed Codex refresh ask offer that key's id over HTTP
    Then each 200 body is only a sealed envelope that opens for its virtual key id or provider row id
    And with strict on, the same asks offering no key are refused with status 403 as sealing_required

  @unit
  Scenario: every nonce store claims a nonce once
    Given the memory nonce store or the Redis nonce store
    When the same nonce is claimed twice
    Then the first claim succeeds and the second is refused, while another nonce still succeeds

  @unit
  Scenario: a sealed answer from this control plane opens on the gateway
    Given the sealed config answer committed for the gateway's test
    When this side's opener reads it, and this side's sealer seals the same answer again
    Then both open to the committed plain config

  @unit
  Scenario: a strict control plane needs a sealing key
    Given strict is on and no sealing public key is set
    When the gateway module is built
    Then it refuses to start, naming LW_GATEWAY_CONFIG_SEALING_PUBLIC_KEY

  @unit
  Scenario: a v2 signature covers the query string
    Given a call signed with a v2 signature for one query string
    When it arrives with another query string
    Then the control plane refuses it as invalid_signature

  @unit
  Scenario: a v2 call that writes is admitted once and refused when sent again
    Given a POST signed with a v2 signature and a nonce
    When it arrives twice
    Then the first is admitted and the second is refused as replayed_nonce

  @unit
  Scenario: a v2 GET or HEAD resent unchanged is admitted again
    Given a GET or a HEAD signed with a v2 signature and a nonce
    When the gateway's transport resends it unchanged
    Then both are admitted

  @unit
  Scenario: a v2 signature made with the previous secret is admitted during a rotation
    Given the control plane has an internal secret and a previous internal secret
    When a call arrives with v1 and v2 signatures made with the previous secret
    Then the control plane admits it

  @unit
  Scenario: a valid v2 signature is checked instead of the v1 signature
    Given a call with a valid v2 signature and a v1 signature that does not match
    When it arrives
    Then the control plane admits it on the v2 signature

  @unit
  Scenario: a nonce store that cannot answer admits the call
    Given the Redis nonce store is not connected, or its claim never answers
    When a POST signed with a valid v2 signature arrives
    Then the control plane admits it and logs nonce_store_unavailable at warn

  @unit
  Scenario: a v1-only signature is admitted while strict is off
    Given strict is off
    When a call arrives with only the v1 signature
    Then the control plane admits it

  @unit
  Scenario: a strict control plane refuses a v1-only signature
    Given strict is on
    When a call arrives with only the v1 signature
    Then the control plane refuses it as missing_signature

  @unit
  Scenario: the shared signer sends the v1 and v2 signatures together
    Given the app-side signer signs a call with a query string
    Then the call carries the v1 signature, a nonce and a v2 signature over the query
    And the v2 signature matches the shared test vector the gateway checks too

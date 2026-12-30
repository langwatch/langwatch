Feature: The gateway opens sealed control plane answers and signs calls once
  The gateway holds an X25519 sealing key (LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY,
  with _PREVIOUS while it rotates) and offers the ids of the keys it holds on
  every control plane call. It opens a sealed config or Codex refresh answer
  once per fetch, so the request path never pays for it. It signs every call
  with a v2 signature over the raw query and a fresh nonce, beside the v1
  signature older control planes check. Decision: ADR-224 decisions 7 to 9.

  @unit
  Scenario: the gateway opens a config answer sealed by the control plane
    Given a config answer sealed by the control plane's sealer to the gateway's key
    When the gateway fetches that config
    Then it reads the same providers, credentials and ETag as the plain answer

  @unit
  Scenario: the gateway opens an answer sealed to its previous key
    Given the gateway holds a current and a previous sealing key
    When a config answer arrives sealed to the previous key
    Then the gateway opens it

  @unit
  Scenario: the gateway refuses a sealed answer bound to another virtual key
    Given a config answer sealed for one virtual key
    When it arrives as the answer for another virtual key
    Then the fetch fails and no config is taken

  @unit
  Scenario: the gateway refuses a sealed answer it holds no key for
    Given a config answer sealed to a key the gateway does not hold
    When the gateway fetches that config
    Then the fetch fails and no config is taken

  @unit
  Scenario: the gateway still reads a plain config answer from an older control plane
    Given a control plane that answers the plain config
    When the gateway fetches that config
    Then it reads the config as before

  @unit
  Scenario: the gateway offers the ids of the sealing keys it holds
    Given the gateway holds a current and a previous sealing key
    When it calls the control plane
    Then X-LangWatch-Gateway-Sealing-Keys lists both key ids

  @unit
  Scenario: the gateway opens a sealed Codex refresh answer
    Given a Codex refresh answer sealed to the gateway's key for that provider row
    When the gateway refreshes the token
    Then it reads the access token and account id

  @unit
  Scenario: the gateway signs each call with a v2 signature over the query and a fresh nonce
    Given the gateway signs two calls with a query string
    Then each carries the v1 signature, a different nonce and a v2 signature over the query
    And the v2 signature matches the shared test vector the control plane checks too

  @unit
  Scenario: the gateway refuses to start with a malformed sealing key
    Given LW_GATEWAY_CONFIG_SEALING_PRIVATE_KEY is not a base64 X25519 private key
    When the gateway loads its config
    Then it refuses to start, naming the variable

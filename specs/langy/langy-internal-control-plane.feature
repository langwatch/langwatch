Feature: The Langy internal control plane keeps the addresses its two halves dial
  As the operator of a LangWatch deployment
  I want the app and the Go agent to keep dialling the same three addresses
  So that upgrading one half never silently strands the other

  `/api/internal/langy` is the control plane between two halves of one
  deployment: the agent's outbound calls back to the app, and the worker's
  inbound frame stream. It is not a customer contract, so it carries no dated
  namespace and no `/api/v1` twin — but the running agent dials these exact
  paths, so they are still a promise.

  The deployment's own shared bearer is checked by the DOOR, ahead of any
  handler, so a route whose author forgets a check still ships authenticated.

  Rule: The three addresses and their door are fixed

    @unit
    Scenario: The control plane publishes its three literal addresses
      Given the Langy internal control plane declaration
      When its addresses are read
      Then it serves the turn-result, credential-revoke and relay-frame paths literally

    @unit
    Scenario: Every route answers behind the deployment's own bearer
      Given the Langy internal control plane declaration
      When each route's door is read
      Then every one of them answers behind the deployment's shared secret and asks no permission

    @unit
    Scenario: The control plane publishes no dated twin
      Given the Langy internal control plane declaration
      When its addressing is read
      Then it is literal and carries no /api/v1 alias

  Rule: The worker is handed the addresses main handed it

    @unit
    Scenario: The worker calls back on the deployment's public origin unless told otherwise
      Given no worker callback override is configured
      When a turn's credentials are composed
      Then the worker calls back on the deployment's public origin
      And a configured worker callback override wins over it

    @unit
    Scenario: The worker reaches the gateway at its internal address before its public one
      Given the gateway's internal and public addresses are both configured
      When a turn's credentials are composed
      Then the worker is handed the internal address
      And a configured worker gateway override wins over both

  Rule: A turn result is counted by who sent the turn

    The turn-result counter carries a `source` label, `health` or `person`, read
    from the idempotency key the turn was admitted under: the health canary mints
    its keys under its own KSUID resource, so its turns never count as a person's.
    Callers choose their own key, so the label is for metrics only and never
    decides access.

    @unit
    Scenario: A health check's turn result counts under the health source
      Given the health canary sent a turn under a key it minted
      When the agent reports the turn's result
      Then the turn result is counted with source health
      And nothing is counted with source person

    @unit
    Scenario: A person's turn result counts under the person source
      Given a person sent a turn under their own idempotency key
      When the agent reports the turn's result
      Then the turn result is counted with source person
      And nothing is counted with source health

    @unit
    Scenario: A turn result whose source cannot be read is not ingested, so the agent retries
      Given a turn whose admission receipt cannot be read
      When the agent reports the turn's result
      Then the call fails
      And the result is neither ingested nor counted

    @integration
    Scenario: The key a turn was admitted under reads back for that turn only
      Given a turn admitted and committed under an idempotency key
      When the key is read back for that turn
      Then it is the key the turn was admitted under
      And another turn in the same conversation reads back no key

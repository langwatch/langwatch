Feature: Model provider and gateway key chain ops functions
  A staff session answers which model provider row a virtual key actually uses without database
  access: the organization's provider rows with a fingerprint of each stored key, and a key's
  allowlist, routing policy and dispatch chain as the gateway's own resolution builds them. No
  function returns key material. ADR-202, amendment 2026-11-25.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia holds the platform-operator grant and has a passkey
    And the organization "ACME" exists with a project "acme-support"

  @integration
  Scenario: org.model_providers answers every provider row at organization, team and project scope
    Given ACME has a provider on the organization, one on a team and a disabled one on a project with no key stored
    And a redeemed "org:metadata" session on ACME naming "org.model_providers"
    When the agent calls "org.model_providers"
    Then each row carries its id, provider type, one scope and scope id, enabled, fallback priority, created and updated times
    And whether a key is stored and the stored key's fingerprint
    And no row name, key, header or other stored credential value

  @integration
  Scenario: org.model_providers reads only the approved organization
    Given another organization has its own provider rows
    When the agent calls "org.model_providers" on ACME
    Then only ACME's rows are read

  @unit
  Scenario: A stored key's fingerprint is a keyed hash of the secret key fields, per organization
    Given two providers storing the same key and a third storing a rotated key
    When their fingerprints are taken under the deployment's key pepper
    Then the first two match, the third differs, and none contains the key
    And the same key in another organization reads different
    And no plain hash of a guessed key matches it
    And changing only a non-secret field, such as the base URL, keeps the fingerprint

  @integration
  Scenario: A provider whose stored key cannot be read says a key is stored with no fingerprint
    Given a provider row whose stored key this process cannot decrypt
    When its ops facts are read
    Then it says a key is stored and its fingerprint is empty

  @integration
  Scenario: org.gateway_key_chain answers one key's allowlist, routing policy and dispatch chain
    Given ACME has a virtual key on a routing policy with a provider allowlist
    And a redeemed "org:metadata" session on ACME naming "org.gateway_key_chain"
    When the agent calls "org.gateway_key_chain" with that key's id
    Then it answers the key's allowlist, routing policy id, routing mode and the chain in dispatch order
    And a product-managed key of ACME answers its chain the same way
    And the providers the routing policy or the allowlist dropped
    And no key secret, key or policy name, or provider credential

  @integration
  Scenario: org.gateway_key_chain answers each key of one project
    Given ACME's project has two virtual keys
    When the agent calls "org.gateway_key_chain" with the project's id
    Then it answers both keys' chains as one page

  @integration
  Scenario: org.gateway_key_chain refuses a key or project outside the organization
    When the agent calls "org.gateway_key_chain" with another organization's key id
    Then it is refused 404 with "staff_function_not_found"
    When the agent calls "org.gateway_key_chain" with another organization's project id
    Then it is refused 404 with "staff_function_not_found"

  @integration
  Scenario: org.gateway_key_chain needs exactly one of a key id or a project id
    When the agent calls "org.gateway_key_chain" with neither, or with both
    Then it is refused 422 with "staff_function_bad_input"
    When the agent calls "org.gateway_key_chain" with a key id and a page cursor
    Then it is refused 422 with "staff_function_bad_input"

  @integration
  Scenario: The gateway answers a key's dispatch chain from the same resolution its config ships
    Given a virtual key on a routing policy whose allowlist names a provider the policy omits
    When the gateway answers the key's dispatch chain
    Then the chain is the bundle's provider order, and the dropped providers are the bundle's own exclusions

  @integration
  Scenario: A request naming an organization refuses a slug or name several organizations answer to
    Given the organization "ACME" has slug "acme" and another organization is named "acme"
    When the agent asks for "org:metadata" on "acme"
    Then it is refused 409 with "organization_ambiguous"
    And the refusal names none of the organizations, since no one has approved the request yet
    When the agent asks for "org:metadata" on ACME's id
    Then the request is created for ACME

  @unit
  Scenario: An organization named by its exact name alone resolves to it
    Given only one organization is named "Globex"
    When a request names "globex"
    Then it resolves to that organization

  @integration
  Scenario: gateway.virtual_keys_by_id answers which organization owns each key id
    Given ACME has a virtual key and Globex has a revoked product-managed virtual key
    And a redeemed "ops:read" session naming "gateway.virtual_keys_by_id"
    When the agent calls "gateway.virtual_keys_by_id" with both key ids and an id no key has
    Then each found id answers its organization's id, slug, name and creation time
    And the key's name, status, purpose, created, revoked and disabled times, principal user id, trace project id and scopes
    And the unknown id answers not found, every id in the order asked
    And no key secret, hashed secret, display prefix, config or email

  @integration
  Scenario: gateway.virtual_keys_by_id takes 1 to 100 key ids
    When the agent calls "gateway.virtual_keys_by_id" with no ids, or with 101
    Then it is refused 422 with "staff_function_bad_input"

  @integration
  Scenario: gateway.virtual_keys_by_id is refused to a session that did not sign it
    Given a redeemed "org:metadata" session on ACME naming "org.model_providers"
    When the agent calls "gateway.virtual_keys_by_id"
    Then it is refused 403 with "staff_function_not_approved"

  @integration
  Scenario: The gateway reads virtual keys by id across organizations from Postgres
    Given keys of two organizations, one revoked, one disabled and one product-managed
    When the gateway reads them by id with an id no key has
    Then each key answers its organization, state, times, principal, trace project and scopes, oldest first
    And the id no key has is left out
    And no key secret, hashed secret, display prefix or config is read

  @integration
  Scenario: orgs.over_blocking_budget answers only the ids of organizations a spent budget blocks
    Given ACME has a team budget that blocks and is spent
    And Globex has a spent budget that only warns, one that blocks and has room, and a spent one on a single key
    And a redeemed "ops:read" session naming "orgs.over_blocking_budget"
    When the agent calls "orgs.over_blocking_budget"
    Then it answers ACME's id and a total of 1
    And no name, budget, limit or amount

  @integration
  Scenario: orgs.over_blocking_budget answers nothing when a budget's spend cannot be read
    Given ACME has a budget that blocks and the budget ledger does not answer
    When the agent calls "orgs.over_blocking_budget"
    Then the call fails, since leaving ACME out would read as not over

  @integration
  Scenario: orgs.over_blocking_budget is not reachable from an organization session
    When the agent asks for "org:metadata" on ACME naming "orgs.over_blocking_budget"
    Then it is refused 422 with "staff_function_scope_mismatch"

  @integration
  Scenario: gateway.guardrail_direction_differences counts the keys whose saved direction differs
    Given ACME and Globex each have an active key that saves a guardrail only under another direction
    And ACME has two such inactive keys, and an organization deleted since has only inactive ones
    And a third organization's keys all save the guardrail's own direction
    And a redeemed "ops:read" session naming "gateway.guardrail_direction_differences"
    When the agent calls "gateway.guardrail_direction_differences"
    Then it answers the active keys with a guardrail, the active keys that differ and the inactive keys that differ
    And each organization with a key that differs, with its id, whether its plan is paid and both counts
    And the organizations with the most active ones come first, then those with the most inactive ones
    And the deleted organization answers no plan
    And no key, no guardrail and no name

  @integration
  Scenario: gateway.guardrail_direction_differences keeps its counts on every page
    Given two organizations have keys whose saved direction differs
    When the agent pages "gateway.guardrail_direction_differences" one organization at a time
    Then each page answers the same counts and the next organization

  @integration
  Scenario: gateway.guardrail_direction_differences is not reachable from an organization session
    When the agent asks for "org:metadata" on ACME naming "gateway.guardrail_direction_differences"
    Then it is refused 422 with "staff_function_scope_mismatch"

  @integration
  Scenario: The gateway counts keys by their saved guardrail direction across organizations
    Given active keys that save a guardrail under its own direction, only under another, and under both
    And keys that are disabled, expired or both, which are off now but can be switched on again or extended
    And keys that are revoked, without a guardrail, or whose guardrail is archived or of another project
    When the gateway counts them per organization
    Then a key counts once however many guardrails it has
    And a key differs only when one of its guardrails is not saved under that guardrail's own direction
    And a disabled or expired key that differs counts once, apart from the active ones
    And an organization with no active key is counted too
    And the revoked and other keys count nowhere

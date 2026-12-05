Feature: An agent changes the plus-address allowlist after its operator approves the change with a passkey
  An operator's agent may ask to list, or to stop listing, one to 25 email domains whose plus
  addresses may share an inbox. The request names the change, the domains and the reason; the operator's passkey
  signs exactly those; the approved session runs that one write and ends. The agent may read the
  allowlist through an ops function. ADR-221, ADR-218, ADR-202.

  Background:
    Given cloud ops is on and the system flag "ops_agent_access_enabled" is on
    And Olivia's agent holds a requester key

  @unit
  Scenario: A plus-address request names the change and one to 25 domains and nothing else
    Given a request body for "signup:allow-plus-domain" with the change "allow" naming "acme-labs.example"
    Then it is a valid request, and so is one with the change "remove" naming three domains
    And one without a change, without a domain, with 26 domains, with the same domain twice, with an organization, with functions, with domains to ban or with a second scope is refused as invalid
    And a request for any other scope naming plus-address domains or a change is refused as invalid

  @unit
  Scenario: The passkey signs the change and every domain
    Given a pending "signup:allow-plus-domain" request to allow "a.example" and "b.example"
    When the approval hash is computed for the same domains with the change "remove", or for one domain more or fewer
    Then the hashes differ
    And naming the same domains in another order gives the same hash

  @integration
  Scenario: The approved session allows exactly the signed domains and ends
    Given Olivia approved allowing "a.example" with her passkey
    When the agent posts "a.example" with the session's ops token
    Then "a.example" is allowlisted, recorded with Olivia as the operator and "agent" as the way it came
    And the session is ended, with a trail row for the call

  @integration
  Scenario: The approved session removes exactly the signed domains and ends
    Given "a.example" is allowlisted
    And Olivia approved removing "a.example" with her passkey
    When the agent sends a delete naming "a.example" with the session's ops token
    Then "a.example" is no longer allowlisted
    And the session is ended

  @integration
  Scenario: A domain allowed in Ops after approval does not spend the approval
    Given Olivia approved allowing "a.example" and "b.example"
    And Pedro allowed "a.example" on the Ops screen before the agent posted
    When the agent posts both domains
    Then "b.example" is allowlisted and "a.example" stays as Pedro allowed it
    And the answer names "a.example" as already in that state
    And the session ends after that one write

  @integration
  Scenario: A body naming a domain the passkey did not sign is refused
    Given Olivia approved allowing "a.example" with her passkey
    When the agent posts "b.example" with the session's ops token
    Then it is refused with "staff_plus_domain_mismatch"
    And nothing changes

  @integration
  Scenario: A method other than the signed change is refused
    Given Olivia approved removing "a.example" with her passkey
    When the agent posts "a.example" to allow it with the session's ops token
    Then it is refused with "staff_plus_domain_mismatch"
    And nothing changes

  @integration
  Scenario: A second write on the same session is refused as ended
    Given Olivia approved allowing "a.example" and the agent posted it
    When the agent posts "a.example" again with the same ops token
    Then it is refused as revoked

  @integration
  Scenario: Only a plus-address session reaches the plus-address routes
    Given a redeemed "ops:read" session, and a redeemed "ops:lease" session
    When each posts a domain to the plus-address route
    Then the door refuses it and nothing changes

  @integration
  Scenario: A request naming a domain the change would refuse is refused before approval
    Given "listed.example" is allowlisted
    When an agent asks to allow "com", "gmail.com", "under_score.example" or "listed.example", or to remove "never-listed.example"
    Then the request is refused with the allowlist's own code
    And no approval is asked for

  @unit
  Scenario: A request to remove a listed domain the name checks now refuse is accepted
    Given "gmail.com" was listed before the name checks refused it
    When an agent asks to remove "Gmail.com"
    Then the request names "gmail.com" for removal
    And asking to allow "gmail.com" is still refused with the allowlist's own code

  @integration
  Scenario: An approved agent reads the allowlist through an ops function
    Given "langwatch.ai" is allowlisted
    And a redeemed "ops:read" session approved for the function "signup.plus_address_domains"
    When the agent calls the function
    Then it answers "langwatch.ai" with its reason, the operator's user id and the way it came

  @integration
  Scenario: The approval page shows the change and the domains
    Given a pending "signup:allow-plus-domain" request to allow "a.example" and "b.example"
    Then Olivia's approval page lists both domains under "Domains to allow (2)" beside the reason
    And it says the agent can make this change once and cannot change any other domain with it
    And a request to remove them lists them under "Domains to stop allowing (2)"

  @integration
  Scenario: The other operators' approval mail names the change and the domains
    Given a pending "signup:allow-plus-domain" request to remove "a.example"
    When Olivia approves it
    Then Pedro's mail names "Stop letting plus addresses share an inbox" and "a.example"
